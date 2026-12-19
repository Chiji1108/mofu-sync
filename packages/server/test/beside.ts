import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import type { Manifest } from '@mofu-sync/definition'
import { fromBase64, toBase64, type Merged } from '@mofu-sync/definition/merge'
import { Actor, PAGE, additive, entries, everyone, merge, type Ask, type Change, type Down, type Entries, type Hello, type Op, type Push, type Row, type Say, type ServerWrite, type Socket, type Visibility } from '../../model/src/model.ts'
import { World, type Step } from '../../model/src/world.ts'
import { Core, Rejected, type Change as Sent, type Changes, type Connection, type FromActor, type Operation, type Page, type Relaying, type Resolution, type Said, type Visibility as Seen, type Welcome } from '../src/index.ts'
import { copyOf, nodeSql } from './node.ts'

// The core beside the model. The world of packages/model is given an actor that does each thing twice: as the model does
// it, in memory, and as the core does it, on SQLite. The devices are sent what the core sends, and after each step the
// two must hold the same. So the model's own checks, its vectors and its random histories are all made of the core.

const value = (name: string, nullable = false) => ({ name, type: 'integer' as const, nullable, representation: 'value' as const })
const text = (name: string) => ({ name, type: 'text' as const, nullable: false, representation: 'value' as const })
const doc = { name: 'doc', type: 'blob' as const, nullable: false, representation: 'payload' as const, format: 'model' }
const columns = [text('id'), value('a'), value('b', true), { ...value('n'), representation: 'counter' as const }, { ...text('s'), representation: 'set' as const }, { ...text('m'), representation: 'map' as const }, doc]
export const manifest: Manifest = {
  actor: 'model',
  tables: [
    { name: 't', key: ['id'], columns, paged: false },
    { name: 'm', key: ['id'], columns: [...columns, text('part')], partitionBy: 'part', paged: true },
    { name: 'c', key: ['id'], columns: [...columns, text('parent')], parent: { table: 'm', by: ['parent'] }, paged: false },
  ],
}

/** The model's document is a list of small numbers, and merging is putting two together. */
export const bytesOf = (numbers: number[]) => toBase64(Uint8Array.from(numbers))
export const numbersOf = (bytes: unknown) => [...fromBase64(bytes as string)]
export const format: Merged = {
  format: 'model',
  merge: (held, arriving) => Uint8Array.from(merge([...held], [...arriving])),
  diff: (current, confirmed) => current.filter((x) => !confirmed.includes(x)),
}

const resolutions: Record<string, Resolution> = {
  overwrite: ({ incoming }) => incoming,
  reject: ({ incoming, conflict }) => (conflict ? new Rejected('in conflict') : incoming),
  first: ({ current, incoming }) => current ?? incoming,
  max: ({ current, incoming }) => Math.max(current as number, incoming as number),
  min: ({ current, incoming }) => Math.min(current as number, incoming as number),
}

/** Whether the core has what a step needs. */
export const has = (_: Step) => true
/** A set's elements, as the model has them: in order. */
const setOf = (text: unknown) => (JSON.parse(text as string) as number[]).sort((x, y) => x - y)
/** A map's entries, as the model has them: its keys in order. */
const mapOf = (text: unknown) => entries({}, JSON.parse(text as string) as Entries, [])

const names = (v: { exclude?: number[]; include?: number[] }) => (v.include ? { include: v.include.map(String) } : { exclude: v.exclude?.map(String) })
const seen = (v: Visibility): Seen => (v.type === 'all' ? null : v.type === 'include' ? { include: v.identities.map(String) } : { exclude: v.identities.map(String) })

const operation = (op: Op): Operation => {
  const at = { seq: op.seq, table: op.table, key: [op.key], gen: String(op.gen), ...(op.atomic !== undefined && { atomic: op.atomic }) }
  if (op.kind === 'insert') return { ...at, kind: 'insert', values: { id: op.key, a: op.a, b: op.b, n: op.n, s: JSON.stringify(op.s ?? []), m: JSON.stringify(op.m ?? {}), doc: bytesOf(op.doc), ...(op.partition !== undefined && { part: op.partition }), ...(op.parent && { parent: op.parent.key }) }, parent: op.parent && String(op.parent.gen), after: op.after === undefined ? undefined : String(op.after), seen: op.seen, at: op.at }
  if (op.kind === 'set') return { ...at, kind: 'update', at: op.at, values: { [op.col]: { value: op.value, base: op.base, on: op.on } } }
  if (op.kind === 'add') return { ...at, kind: 'update', amounts: { n: { amount: op.amount, on: op.on } } }
  if (op.kind === 'elements') return { ...at, kind: 'update', elements: { s: { added: op.added, removed: op.removed, on: op.on } } }
  if (op.kind === 'entries') return { ...at, kind: 'update', entries: { m: { set: op.set, removed: op.removed, on: op.on } } }
  if (op.kind === 'merge') return { ...at, kind: 'update', payloads: { doc: { payload: bytesOf(op.payload), on: op.on } } }
  if (op.kind === 'delete') return { ...at, kind: 'delete' }
  throw new Error(`the core has no ${op.kind}`)
}

/** What the core sent, as the model's device reads it. */
const changes = (c: Sent): Change[] => {
  const at = { table: c.table as 't' | 'm' | 'c', key: c.key[0] as string, gen: Number(c.gen) }
  if (c.kind === 'delete') return [{ ...at, kind: 'delete' }]
  if (c.kind === 'insert') {
    const held = (col: 'a' | 'b') => ({ value: c.values[col] as number, ver: c.versions?.[col] ?? c.arrival })
    const row: Row = { gens: [at.gen, ...(c.gens ?? []).map(Number)], a: held('a'), b: held('b'), n: c.values.n as number, s: setOf(c.values.s), m: mapOf(c.values.m), doc: numbersOf(c.values.doc), arrival: c.arrival, partition: c.values.part as string | undefined, parent: typeof c.values.parent === 'string' ? { key: c.values.parent, gen: 0 } : undefined, visibility: everyone, restarted: c.restarted ?? {}, edited: {}, wrote: { columns: {}, gens: [] } }
    return [{ ...at, kind: 'insert', row }]
  }
  return [
    ...(c.gens ?? []).map((g): Change => ({ ...at, kind: 'update', coalesced: Number(g) })),
    ...Object.entries(c.values).map(([col, v]): Change => {
      const gen = c.restarted?.[col]
      return { ...at, kind: 'update', [col]: col === 'n' ? v : col === 's' ? setOf(v) : col === 'm' ? mapOf(v) : col === 'doc' ? numbersOf(v) : { value: v, ver: c.versions![col] }, ...(gen !== undefined && { restarted: { col: col as 'a', gen } }) }
    }),
  ]
}

class Line implements Connection {
  readonly client: string
  identity: string
  closed = false
  place: Connection['place'] = null
  sent: string[] = []
  asked: Ask['which'][] = []
  presences: Connection['presences']
  as: Connection['as']
  constructor(client: string, identity: string) {
    this.client = client
    this.identity = identity
  }
  send(message: FromActor) {
    assert.ok(!this.closed, 'something was sent on a connection that was closed')
    this.sent.push(JSON.stringify(message))
  }
  close() {
    this.closed = true
  }
  /** The messages since last read. Parts are joined, as a device takes them in as one. */
  read(conns: Map<number, number>): Down[] {
    const out: Down[] = []
    let part: Change[] = []
    for (const m of this.sent.splice(0).map((s) => JSON.parse(s) as Welcome | Changes | Page | Said | { type: 'incompatible' })) {
      if (m.type === 'welcome') out.push({ type: 'welcome', actor: Number(m.actor), fullResync: m.fullResync, lastBatch: m.lastBatch })
      else if (m.type === 'incompatible') out.push(m)
      else if (m.type === 'said') out.push('event' in m ? { type: 'said', identity: m.identity === null ? null : Number(m.identity), event: m.event as number } : { type: 'said', conn: conns.get(m.connection)!, identity: Number(m.identity), speaker: m.speaker, presence: m.presence as number | null })
      else if (m.type === 'page') {
        const rows = m.rows.map((r) => ({ table: r.table as 'm' | 'c', key: r.key[0] as string, row: (changes(r)[0] as Extract<Change, { kind: 'insert' }>).row }))
        out.push({ type: 'page', which: this.asked[m.request]!, rows, ranges: m.ranges.map((r) => ({ partition: r.partition as string, after: r.after, through: r.through ?? null })), version: m.version, gone: (m.gone ?? []).map((k) => k[0] as string) })
      }
      else {
        part.push(...m.changes.flatMap(changes))
        if (m.more) continue
        // They come in the order of their versions. The device takes the deletes first and the inserts last, a row after the one it follows.
        const order = (c: Change) => ['delete', 'update', 'insert'].indexOf(c.kind) * 2 + Number(c.table === 'c')
        part.sort((x, y) => order(x) - order(y))
        out.push({ type: 'line', changes: part, after: m.after, version: m.version, batch: m.batch, results: m.results?.map(([seq, result]) => [seq, result]), caughtUp: m.caughtUp ?? false })
        part = []
      }
    }
    assert.equal(part.length, 0, 'the last part never came')
    return out
  }
}

// What is private is kept out of the copy the world makes of an actor.
export class BothActor extends Actor {
  #db = new DatabaseSync(':memory:')
  #core!: Core
  #lines = new Map<Socket, Line>()
  /** By what number the model knows the sockets the core has numbered. */
  #conns = new Map<number, number>()
  #copy?: DatabaseSync
  #partBytes: number
  /** The operation being applied, for what the app's check says of it. */
  #say?: Say
  #op?: { bad?: boolean; exclude?: number[]; include?: number[] }

  constructor(partBytes: number) {
    super()
    this.#partBytes = partBytes
    this.#db.exec(`create table t (id text primary key not null, a integer not null, b integer, n integer not null, s text not null default '[]', m text not null default '{}', doc blob not null); create table m (id text primary key not null, a integer not null, b integer, n integer not null, s text not null default '[]', m text not null default '{}', doc blob not null, part text not null); create table c (id text primary key not null, a integer not null, b integer, n integer not null, s text not null default '[]', m text not null default '{}', doc blob not null, parent text not null)`)
    this.#wake()
  }

  /** The core as it starts: with nothing but its database. */
  #wake(another = false) {
    const actor = this
    // The model's rules change as it goes: each is looked up as it is asked for.
    const both = () => ({ get a() { return rule('a') }, get b() { return rule('b') } })
    const rule = (col: 'a' | 'b') => (actor.rules[col] === 'latestEdit' ? 'latestEdit' : resolutions[actor.rules[col]]!)
    const relayed: Relaying = () => (this.#say!.bad ? new Rejected('the check') : { exclude: this.#say!.exclude.map(String) })
    this.#core = new Core({
      failed: () => {}, formats: [format], relay: { presence: relayed, broadcast: relayed },
      sql: nodeSql(this.#db), manifest, partBytes: this.#partBytes, pageSize: { m: PAGE }, newActorId: () => String(this.id), now: () => this.now,
      resolutions: { t: both(), m: both(), c: both() },
      check: () => (this.#op!.bad ? new Rejected('the check') : names(this.#op!)),
      takes: (contract) => additive(JSON.parse(contract), this.contract),
      downstream: { actor: 'one', tables: { t: true, m: true, c: true } },
    })
    this.#core.start(another)
  }
  backUp() {
    this.#stored()
    this.#copy = copyOf(this.#db)
  }

  /** What the core said it would have told, by what the model said: the world keeps the model's where the call is known to have stored it. */
  #telling = new WeakMap<object, Parameters<Core['tellStored']>[0]>()
  #stored() {
    const told = this.#telling.get(this.told)
    if (told) this.#core.tellStored(told)
    this.#telling.delete(this.told)
  }
  override deliverDownstream(most?: number) {
    this.#stored()
    const model = super.deliverDownstream(most)
    const core = this.#core.tellNext(most)!
    const said = (r: { pass: number; version: number; kind: string; table?: string; key?: unknown }) => [r.pass, r.version, r.kind, r.table, Array.isArray(r.key) ? r.key[0] : r.key]
    assert.deepEqual(core.records.map(said), model.records.map(said), 'told downstream')
    for (const [i, r] of core.records.entries()) {
      const m = model.records[i]!
      if (r.kind !== 'row' || m.kind !== 'row') continue
      assert.deepEqual([r.values.a, r.values.b, r.values.n, r.visibility, r.follows], [m.row.a.value, m.row.b.value, m.row.n, seen(m.row.visibility), m.row.parent ? [[m.row.parent.key]] : []])
    }
    assert.deepEqual(core.told, model.told)
    this.#telling.set(model.told, core.told)
    return model
  }
  override tellAgain() {
    this.#stored()
    super.tellAgain()
    this.#core.republish()
  }
  override tellEnd() {
    this.#stored()
    const model = super.tellEnd()
    const { format: _, actor: __, ...core } = this.#core.ending!
    assert.deepEqual(core, model)
    return model
  }
  goBack() {
    if (this.#copy) this.#db = copyOf(this.#copy)
  }

  /** The model's own messages are taken out, and the core's put where they were. */
  #instead(model: () => void) {
    const from = new Map([...this.#lines.keys()].map((s) => [s, s.down.length]))
    model()
    for (const [sock, line] of this.#lines) {
      // The device says at once that it has each part, and the model's takes in the whole.
      while (line.place && !line.closed) this.#core.next(line)
      const core = line.read(this.#conns)
      const kinds = (ms: Down[]) => ms.map((m) => m.type)
      const mine = sock.down.slice(from.get(sock))
      assert.deepEqual(kinds(core), kinds(mine), `sent to ${line.client}`)
      sock.down = [...sock.down.slice(0, from.get(sock)), ...core]
      assert.equal(line.closed, !sock.open || mine.some((m) => m.type === 'incompatible'))
      if (line.closed) this.#lines.delete(sock)
    }
    for (const [sock, line] of this.#lines) if (line.as) this.#conns.set(line.as.number, sock.conn)
    this.#same()
  }
  #same() {
    const core = this.#core
    assert.deepEqual([core.id, core.version], [String(this.id), this.version])
    // Since the beginning, and not all there is: that is of the tables held whole alone.
    const held = [...core.changes(0)].map(({ change: c, visibility }) => {
      const r = (changes(c)[0] as Extract<Change, { kind: 'insert' }>).row
      return [c.table + c.key[0], r.gens, r.a, r.b, r.n, r.s, r.m, r.doc, r.arrival, r.partition, r.parent?.key, r.restarted, visibility]
    })
    const model = (['t', 'm', 'c'] as const).flatMap((t) => [...this.db[t]].map(([key, r]) => [t + key, r.gens, r.a, r.b, r.n, r.s, r.m, r.doc, r.arrival, r.partition, r.parent?.key, r.restarted, seen(r.visibility)]))
    const sorted = (rows: unknown[][]) => rows.sort((x, y) => (x[0]! < y[0]! ? -1 : 1))
    assert.deepEqual(sorted(held), sorted(model))
  }

  override start(another = false) {
    this.#stored()
    const sockets = this.sockets
    super.start(another)
    this.#wake(another)
    if (another) this.#lines.clear()
    else this.#core.resume([...sockets.values()].filter((s) => s.open && this.#lines.has(s)).map((s) => this.#lines.get(s)!))
    this.#same()
  }
  override hello(sock: Socket, h: Hello): undefined {
    const line = new Line(String(h.client), String(h.identity))
    this.#lines.set(sock, line)
    this.#core.hello(line, { type: 'hello', contract: JSON.stringify(h.contract), client: line.client, account: line.identity, actor: h.actor === null ? null : String(h.actor), cursor: h.cursor, syncedIdentity: String(h.syncedIdentity) })
    this.#instead(() => super.hello(sock, h))
  }
  override push(client: number, p: Push, from?: Socket) {
    const line = this.#lines.get(from ?? this.sockets.get(client)!)
    // The app's check is not told which operation it is asked of: it is the one whose table the core last looked at.
    const noting = (op: Op, said = operation(op), { table } = said) => Object.defineProperty(said, 'table', { get: () => ((this.#op = op), table), enumerable: true })
    if (line) this.#core.push(line, { type: 'push', batch: p.batch, ops: p.ops.map((op) => noting(op)), own: p.own.map((o): [number, number] => [o.after, o.version]) })
    this.#instead(() => super.push(client, p, from))
  }
  override ask(sock: Socket, q: Ask) {
    const line = this.#lines.get(sock)
    if (line) {
      const at = { type: 'ask' as const, request: line.asked.push(q.which) - 1, table: 'm' }
      const { which } = q
      this.#core.ask(line, typeof which === 'object' && 'keys' in which ? { ...at, keys: which.keys.map((k) => [k]) } : { ...at, partition: q.partition!, ...(typeof which === 'object' && which) } as Parameters<Core['ask']>[1])
    }
    this.#instead(() => super.ask(sock, q))
  }
  override serverWrite(w: ServerWrite) {
    const key = [w.key]
    const there = this.db[w.table].has(w.key)
    if (w.kind === 'insert' && w.table === 'c' && !there && !this.db.m.has(w.parentKey)) {
      assert.throws(() => this.#core.insert('c', { id: w.key, a: w.a, b: w.b, n: w.n, s: '[]', m: '{}', doc: bytesOf(w.doc), parent: w.parentKey }, '0'), /was gone/)
    } else if ((w.kind === 'insert') !== there) {
      // The model counts its generations, so the core's is the next it will make.
      if (w.kind === 'insert') {
        return this.#instead(() => {
          super.serverWrite(w)
          const gen = String(this.db[w.table].get(w.key)!.gens[0])
          this.#core.insert(w.table, { id: w.key, a: w.a, b: w.b, n: w.n, s: '[]', m: '{}', doc: bytesOf(w.doc), ...(w.table === 'm' && { part: w.partition }), ...(w.table === 'c' && { parent: w.parentKey }) }, gen, names(w))
        })
      }
      if (w.kind === 'set') this.#core.update(w.table, key, { [w.col]: w.value })
      else if (w.kind === 'add') this.#core.update(w.table, key, {}, { n: w.amount })
      else if (w.kind === 'restart') this.#core.restartColumns(w.table, key, { [w.col]: w.col === 'doc' ? bytesOf([w.value!]) : w.col === 's' ? JSON.stringify([w.value]) : w.col === 'm' ? JSON.stringify({ x: w.value }) : w.value })
      else if (w.kind === 'merge') this.#core.update(w.table, key, { doc: bytesOf(w.payload) })
      else if (w.kind === 'delete') this.#core.delete(w.table, key)
    }
    this.#instead(() => super.serverWrite(w))
  }
  override closed(sock: Socket) {
    const line = this.#lines.get(sock)
    // One the core is to close itself is found closed by `#instead`.
    if (!line || line.closed || this.sockets.get(Number(line.client)) !== sock) return super.closed(sock)
    this.#core.closed(line)
    this.#lines.delete(sock)
    this.#instead(() => super.closed(sock))
  }
  override say(sock: Socket, m: Say) {
    const line = this.#lines.get(sock)
    this.#say = m
    if (line) this.#core.say(line, 'event' in m ? { type: 'say', event: m.event } : { type: 'say', speaker: m.speaker, presence: m.presence })
    this.#instead(() => super.say(sock, m))
  }
  override broadcast(event: number) {
    this.#core.broadcast(event)
    this.#instead(() => super.broadcast(event))
  }
  override expire() {
    super.expire()
    // The model keeps a client's last results for good.
    const kept = this.#db.prepare('select client, results from mofu_clients').all()
    this.#core.expire(Infinity)
    for (const c of kept) this.#db.prepare('update mofu_clients set results = ? where client = ?').run(c.results as string, c.client as string)
    this.#same()
  }
}

export class BothWorld extends World {
  constructor(devices: number, partBytes = 1_000_000) {
    super(devices)
    this.actor = new BothActor(partBytes)
  }
  override step(s: Step) {
    const actor = this.actor as BothActor
    if (s.do === 'actorBackup') actor.backUp()
    if (s.do === 'actorRestore') actor.goBack()
    super.step(s)
  }
}
