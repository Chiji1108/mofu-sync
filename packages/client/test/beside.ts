import { HoldingDevice } from './held.ts'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import type { Ask as Asked, Change as Sent, Changes, Operation, Page } from '@mofu-sync/server'
import { additive, entries, merge, type Ask, type Change, type Contract, type Entries, type Device as Model, type Down, type Op, type Row as ModelRow, type Up } from '../../model/src/model.ts'
import { World, type Step } from '../../model/src/world.ts'
import { copyOf } from '../../server/test/node.ts'
import { bytesOf, format, has as serverHas, manifest, numbersOf } from '../../server/test/beside.ts'
import { ClientUnconfirmed, type Session } from '../src/device.ts'
import { fromHex } from '../src/table.ts'
import { definitionOf, nodeDatabase } from './node.ts'

// The client beside the model. Each device of the world has another at its side, on SQLite. It is written to as an app
// writes, is sent what the model's is sent, and after each step the two must hold the same, send the same and have told
// the app the same.

const ACTOR = 'workspace/w'
const ID = 'w'
const numbers = (hex: unknown) => (hex === null || hex === undefined ? [] : merge([], [...fromHex(hex as string)]))

/** So few rows of a table are taken in at a time, where it is said: what a table of many rows goes through is then gone through by a few. */
const rowsAtOnce = process.env.AT_ONCE ? Number(process.env.AT_ONCE) : undefined

class Twin {
  db = new DatabaseSync(':memory:')
  device!: HoldingDevice
  kept = new Map()
  session?: Session
  told: [number, string][] = []
  /** The number of each request on its way, by what it is for. */
  requests = new Map<string, number>()
  discarded = 0
  /** The model counts its generations; the client's are random. Each by the other. */
  mine = new Map<number, string>()
  theirs = new Map<string, number>()
  copy?: DatabaseSync
  contract: Contract = { family: 0, level: 0 }
  client: number

  constructor(client: number) {
    this.client = client
    this.db.exec(`create table t (id text primary key not null, a integer not null, b integer, n integer not null, s text not null default '[]', m text not null default '{}', doc blob not null, workspace text, draft text) without rowid; create table m (id text primary key not null, a integer not null, b integer, n integer not null, s text not null default '[]', m text not null default '{}', doc blob not null, part text not null, workspace text); create table c (id text primary key not null, a integer not null, b integer, n integer not null, s text not null default '[]', m text not null default '{}', doc blob not null, parent text not null, workspace text)`)
  }
  get definition() {
    const { manifest: of } = definitionOf(manifest.tables)
    return { format: 1 as const, digest: JSON.stringify(this.contract), manifest: { ...of, contract: this.contract } }
  }
  async start() {
    this.session = undefined
    this.device = new HoldingDevice(nodeDatabase(() => this.db), { identity: 'one', definitions: [this.definition], formats: [format], rowsAtOnce })
    this.device.held = this.kept
    await this.device.start(String(this.client), { only: (was, now) => additive((was as typeof this.definition.manifest).contract, (now as typeof this.definition.manifest).contract) })
    await this.hear()
  }
  /** The app deals with what it is told. */
  async hear() {
    for (const { id, outcome } of await this.device.outcomes()) {
      this.told.push([id, outcome.kind])
      if (!('reason' in outcome) && this.handing) this.discarded++
      await this.device.dealtWith(id)
    }
  }
  handing = false

  gen(g: number) {
    return this.mine.get(g) ?? String(g)
  }
  back(g: string) {
    return this.theirs.get(g) ?? Number(g)
  }
  /** One operation of the client's as the model has it. */
  op(o: Operation, said: (bytes: unknown) => number[] = numbersOf): object {
    const at = { seq: o.seq, table: o.table, key: o.key[0], gen: this.back(o.gen), atomic: o.atomic }
    if (o.kind === 'delete') return { ...at, kind: 'delete' }
    if (o.kind === 'insert') return { ...at, kind: 'insert', a: o.values.a, b: o.values.b, n: o.values.n, doc: said(o.values.doc), partition: o.values.part, parent: o.parent && [o.values.parent, this.back(o.parent)], after: o.after && this.back(o.after), seen: o.seen }
    if (o.elements?.s) return { ...at, kind: 'elements', added: [...o.elements.s.added].sort(), removed: [...o.elements.s.removed].sort(), on: o.elements.s.on }
    if (o.entries?.m) return { ...at, kind: 'entries', set: mapped(o.entries.m.set), removed: [...o.entries.m.removed].sort(), on: o.entries.m.on }
    if (o.payloads?.doc) return { ...at, kind: 'merge', payload: said(o.payloads.doc.payload), on: o.payloads.doc.on }
    const [[col, w] = []] = Object.entries(o.values ?? {})
    if (w) return { ...at, kind: 'set', col, value: w.value, base: w.base, on: w.on }
    return { ...at, kind: 'add', amount: o.amounts!.n!.amount, on: o.amounts!.n!.on }
  }
}
const modelOp = ({ seq, table, key, gen, atomic, ...o }: Op): object => {
  const at = { seq, table, key, gen, atomic, kind: o.kind }
  if (o.kind === 'insert') return { ...at, a: o.a, b: o.b, n: o.n, doc: o.doc, partition: o.partition, parent: o.parent && [o.parent.key, o.parent.gen], after: o.after, seen: o.seen }
  if (o.kind === 'set') return { ...at, col: o.col, value: o.value, base: o.base, on: o.on }
  if (o.kind === 'elements') return { ...at, added: o.added, removed: o.removed, on: o.on }
  if (o.kind === 'entries') return { ...at, set: mapped(o.set), removed: [...o.removed].sort(), on: o.on }
  if (o.kind === 'merge') return { ...at, payload: o.payload, on: o.on }
  return o.kind === 'add' ? { ...at, amount: o.amount, on: o.on } : at
}
const plain = (x: unknown) => JSON.parse(JSON.stringify(x))
/** A set's elements, as the model has them: in order. */
const sorted = (text: unknown) => (JSON.parse(text as string) as number[]).sort((x, y) => x - y)
/** A map's entries, as the model has them: its keys in order. */
const mapped = (held: unknown) => entries({}, (typeof held === 'string' ? JSON.parse(held) : held) as Entries, [])

const wire = (c: Change, gen: (g: number) => string): Sent => {
  const at = { table: c.table, key: [c.key], gen: gen(c.gen) }
  if (c.kind === 'delete') return { ...at, kind: 'delete' }
  if (c.kind === 'insert') {
    const { row: r } = c
    const versions = Object.fromEntries((['a', 'b'] as const).filter((x) => r[x].ver !== r.arrival).map((x) => [x, r[x].ver]))
    return { ...at, kind: 'insert', arrival: r.arrival, gens: r.gens.slice(1).map(gen), values: { id: c.key, a: r.a.value, b: r.b.value, n: r.n, s: JSON.stringify(r.s), m: JSON.stringify(r.m), doc: bytesOf(r.doc), ...(c.table === 'm' && { part: r.partition! }), ...(c.table === 'c' && { parent: r.parent!.key }) }, versions, restarted: r.restarted as Record<string, number> }
  }
  const values: Record<string, string | number | null> = {}
  const versions: Record<string, number> = {}
  for (const x of ['a', 'b'] as const) if (c[x]) (values[x] = c[x]!.value), (versions[x] = c[x]!.ver)
  if (c.n !== undefined) values.n = c.n
  if (c.s) values.s = JSON.stringify(c.s)
  if (c.m) values.m = JSON.stringify(c.m)
  if (c.doc) values.doc = bytesOf(c.doc)
  return { ...at, kind: 'update', gens: c.coalesced === undefined ? undefined : [gen(c.coalesced)], values, versions, restarted: c.restarted && { [c.restarted.col]: c.restarted.gen } }
}

const what = (a: Ask) => JSON.stringify([a.partition, typeof a.which === 'object' && 'keys' in a.which ? 'keys' : a.which])

export class ClientWorld {
  world: World
  twins: Twin[]
  private begun = false
  constructor(devices: number) {
    this.world = new World(devices)
    this.twins = this.world.devices.map((d) => new Twin(d.id))
  }

  async step(s: Step) {
    if (!this.begun) for (const t of this.twins) await t.start()
    this.begun = true
    const { world } = this
    const about = 'd' in s ? { twin: this.twins[s.d]!, dev: world.devices[s.d]!, sock: world.socks[s.d]! } : undefined
    const down = s.do === 'deviceReads' && about!.sock.open ? structuredClone(about!.sock.down[0]) : undefined
    const was = about && { up: about.sock.up.length, unconfirmed: about.dev.unconfirmed }
    world.step(s)
    if (about) await this.follow(s as Step & { d: number }, about.twin, about.dev, down, was!)
    for (const [d, twin] of this.twins.entries()) this.same(twin, world.devices[d]!, s.do === 'deviceRestore')
  }

  private async follow(s: Step & { d: number }, twin: Twin, dev: Model, down: Down | undefined, was: { up: number; unconfirmed: boolean }) {
    const { db } = twin
    const sock = this.world.socks[s.d]!
    const sentNow = (type: string) => sock.up.findLast((m) => m.type === type)
    switch (s.do) {
      case 'insert':
        if (s.table === 'c') {
          const make = () => db.prepare(`insert into c (id, a, b, n, doc, parent, workspace) select ?, ?, ?, ?, ?, ?, ? where not exists (select 1 from c where id = ?)`).run(s.key, s.a, s.b, s.n, Uint8Array.from(s.doc), s.parentKey, ID, s.key)
          if (db.prepare('select 1 from m where id = ?').get(s.parentKey) || db.prepare('select 1 from c where id = ?').get(s.key)) make()
          else assert.throws(make, /follows is not here/)
          break
        }
        db.prepare(`insert into ${s.table} (id, a, b, n, doc, workspace${s.table === 'm' ? ', part' : ''}) select ?, ?, ?, ?, ?, ?${s.table === 'm' ? ', ?' : ''} where not exists (select 1 from ${s.table} where id = ?)`).run(s.key, s.a, s.b, s.n, Uint8Array.from(s.doc), ID, ...(s.table === 'm' ? [s.partition] : []), s.key)
        break
      case 'set':
        db.prepare(`update ${s.table} set ${s.col} = ? where id = ?`).run(s.value, s.key)
        break
      case 'add':
        db.prepare(`update ${s.table} set n = n + ? where id = ?`).run(s.amount, s.key)
        break
      case 'elements':
        // The app writes the set whole, in whatever order it has it.
        db.prepare(`update ${s.table} set s = ? where id = ?`).run(JSON.stringify([...s.value].reverse()), s.key)
        break
      case 'entries':
        // The app writes the map whole, with its keys in whatever order it has them.
        db.prepare(`update ${s.table} set m = ? where id = ?`).run(JSON.stringify(Object.fromEntries(Object.entries(s.value).reverse())), s.key)
        break
      case 'merge': {
        // As an editor does: it writes the whole of what it shows, with what was added.
        const row = db.prepare(`select doc from ${s.table} where id = ?`).get(s.key)
        if (!row) break
        const [was, now] = [[...(row.doc as Uint8Array)], merge([...(row.doc as Uint8Array)], s.payload)]
        // With nothing new it may all the same be other bytes: here one thing is said twice.
        db.prepare(`update ${s.table} set doc = ? where id = ?`).run(Uint8Array.from(now.length === new Set(was).size ? [...was, was[0]!] : now), s.key)
        break
      }
      case 'delete':
        db.prepare(`delete from ${s.table} where id = ?`).run(s.key)
        break
      case 'atomic':
        // The app's own transaction, with its writes made in it as they are made anywhere.
        await twin.device.atomic(ACTOR, async () => {
          for (const w of s.writes) await this.follow({ ...w, d: s.d }, twin, dev, down, was)
        })
        break
      case 'connect':
      case 'reopen': {
        const hello = sock.open ? sentNow('hello') : undefined
        if (!hello || (s.do === 'connect' && twin.session)) break
        const opened = await twin.device.open(ACTOR)
        twin.session = opened.session
        twin.requests.clear()
        const h = hello as Extract<Up, { type: 'hello' }>
        assert.deepEqual(opened.hello, { type: 'hello', contract: JSON.stringify(h.contract), client: String(h.client), account: 'one', actor: h.actor === null ? null : String(h.actor), cursor: h.cursor, syncedIdentity: h.actor === null ? null : String(h.syncedIdentity) })
        break
      }
      case 'want':
        await twin.device.want(part(s.partition))
        break
      case 'unwant':
        await twin.device.unwant(part(s.partition))
        break
      case 'older':
        await twin.device.readOn(part(s.partition))
        await this.asks(twin, sock, was.up)
        break
      case 'around':
        await twin.device.want(part(s.partition))
        await twin.device.readOn(part(s.partition), [{ before: s.at }, { after: s.at }])
        await this.asks(twin, sock, was.up)
        break
      case 'fetch':
        await twin.device.fetch(ACTOR, 'm', [[s.key]])
        await this.asks(twin, sock, was.up)
        break
      case 'push': {
        if (!sock.open || !twin.session) break
        await this.asks(twin, sock, was.up)
        const pushed = await twin.device.push(twin.session)
        const p = sock.up.slice(was.up).find((m) => m.type === 'push')
        assert.equal(!!pushed, !!p, 'whether there was something to push')
        if (pushed && p) {
          this.pushed++
          const [mine, theirs] = [pushed.ops.map((o) => twin.op(o, (bytes) => merge([], numbersOf(bytes)))), p.ops.map(modelOp)]
          // Where the document it was made on is not the one confirmed, the actor passes over the payload, and the device may send more of it.
          for (const [i, o] of p.ops.entries()) {
            const held = dev.confirmed[o.table].get(o.key)
            if (o.kind !== 'merge' || (held?.gens.includes(o.gen) && held.restarted.doc === o.on)) continue
            const sent = mine[i] as { payload: number[] }
            assert.ok(o.payload.every((x) => sent.payload.includes(x)), 'a payload for a document that is no more')
            // It is sent again as it was sent.
            const kept = dev.outbox.find((x) => x.seq === o.seq)
            if (kept?.kind === 'merge') kept.payload = sent.payload
            sent.payload = o.payload
          }
          assert.deepEqual(plain({ batch: pushed.batch, ops: mine, own: pushed.own }), plain({ batch: p.batch, ops: theirs, own: p.own.map((o) => [o.after, o.version]) }))
        }
        break
      }
      case 'deviceReads': {
        if (!down || !twin.session) break
        if (down.type === 'incompatible' || down.type === 'said') break
        if (down.type === 'welcome') {
          const found = await twin.device.welcome(twin.session, { type: 'welcome', actor: String(down.actor), identity: String(dev.identity), version: 0, lastBatch: down.lastBatch, fullResync: down.fullResync }).then(() => false, (e) => {
            if (e instanceof ClientUnconfirmed) return true
            throw e
          })
          assert.equal(found, dev.unconfirmed)
          break
        }
        if (down.type === 'page') {
          const asked = { partition: typeof down.which === 'object' && 'keys' in down.which ? undefined : down.ranges[0]!.partition, which: down.which } as Ask
          const is = what(asked)
          const rows = down.rows.map((r) => wire({ table: r.table, key: r.key, gen: r.row.gens[0]!, kind: 'insert', row: r.row }, (g) => twin.gen(g)) as Page['rows'][number])
          await twin.device.page(twin.session, { type: 'page', request: twin.requests.get(is)!, rows, ranges: down.ranges.map((r) => ({ partition: r.partition, after: r.after, ...(r.through !== null && { through: r.through }) })), version: down.version, gone: down.gone.map((k) => [k]) })
          this.pages++
          break
        }
        assert.equal(down.type, 'line')
        const m = down as Extract<Down, { type: 'line' }>
        // In as many parts as there are changes.
        const all = m.changes.map((c) => wire(c, (g) => twin.gen(g)))
        twin.handing = m.after === undefined
        for (const c of all.slice(0, -1)) assert.equal(await twin.device.receive(twin.session, { type: 'changes', changes: [c], after: m.after, version: 0, more: true }), false)
        const last: Changes = { type: 'changes', changes: all.slice(-1), after: m.after, version: m.version, caughtUp: m.caughtUp, batch: m.batch, results: m.results as Changes['results'] }
        // After parts it asks again for what did not come. The model has no parts, and answers what it was asked before them.
        const asked = [...twin.session.asked]
        assert.equal(await twin.device.receive(twin.session, last), true)
        await twin.hear()
        for (const [n, a] of asked) twin.session.asked.set(n, a)
        twin.handing = false
        break
      }
      case 'update':
        twin.contract = dev.contract
        twin.handing = true
        await twin.start()
        twin.handing = false
        break
      case 'deviceBackup':
        twin.copy = copyOf(db)
        break
      case 'deviceRestore':
        if (!twin.copy) break
        twin.db = copyOf(twin.copy)
        twin.handing = true
        await twin.start()
        twin.handing = false
        break
      case 'startAsNewClient':
        if (!was.unconfirmed) break
        twin.client = dev.id
        twin.handing = true
        await twin.device.startAsNewClient(String(dev.id))
        await twin.hear()
        twin.handing = false
        break
    }
    // Its generation was made by the trigger.
    for (const o of dev.outbox) {
      if (o.kind !== 'insert' || twin.mine.has(o.gen)) continue
      // Inside a transaction the model has made all of its writes already, and the app not yet.
      const made = twin.db.prepare(`select op ->> '$.gen' as gen from mofu_outbox where seq = ?`).get(o.seq)?.gen as string | undefined
      if (made === undefined) continue
      twin.mine.set(o.gen, made)
      twin.theirs.set(made, o.gen)
    }
  }
  pushed = 0
  pages = 0

  /** What it asks for now is what the model's has asked for. */
  private async asks(twin: Twin, sock: World['socks'][number], from: number) {
    if (!sock.open || !twin.session) return
    const theirs = sock.up.slice(from).filter((m) => m.type === 'ask')
    const mine = await twin.device.asks(twin.session)
    const said = (a: Asked) => ('keys' in a ? { keys: a.keys.map((k) => k[0]).sort() } : { partition: a.partition, before: a.before, after: a.after })
    const sorted = (xs: object[]) => plain(xs).sort((x: object, y: object) => (JSON.stringify(x) < JSON.stringify(y) ? -1 : 1))
    assert.deepEqual(sorted(mine.map(said)), sorted(theirs.map((a) => (typeof a.which === 'object' && 'keys' in a.which ? { keys: [...a.which.keys].sort() } : { partition: a.partition, ...(a.which !== 'newest' && a.which) }))), 'what is asked for')
    for (const a of mine) {
      const which = 'keys' in a ? { keys: [] } : a.before !== undefined ? { before: a.before } : a.after !== undefined ? { after: a.after } : 'newest'
      twin.requests.set(what({ type: 'ask', partition: 'keys' in a ? undefined : (a.partition as string), which }), a.request)
    }
  }

  private sameRows(twin: Twin, dev: Model, t: 't' | 'm' | 'c') {
    const { db } = twin
    const columns = `id, a, b, n, s, m, lower(hex(doc)) as doc${t === 'm' ? ', part' : t === 'c' ? ', parent' : ''}`
    const sees = [...dev.visible()[t]].sort(([x], [y]) => (x < y ? -1 : 1))
    assert.deepEqual(plain(db.prepare(`select ${columns} from ${t} order by id`).all().map((r) => ({ ...r, s: sorted(r.s), m: mapped(r.m), doc: numbers(r.doc) }))), plain(sees.map(([id, r]) => ({ id, a: r.a.value, b: r.b.value, n: r.n, s: r.s, m: r.m, doc: merge([], r.doc), part: r.partition, parent: r.parent?.key }))), 'what the app sees')
    const kept = new Map(db.prepare('select json_extract(\'["\' || replace("key", \'\'\'\', \'\') || \'"]\', \'$[0]\') as id, arrival, pending, mofu from mofu_rows where "table" = ?').all(t).map((r) => [r.id as string, r]))
    const meta = (r: { gens: string[]; arrival: number | null; versions: Record<string, number>; restarted: object }, values: Record<string, unknown>) => [r.gens.map((g) => twin.back(g)), r.arrival, ...(['a', 'b'] as const).flatMap((c) => [values[c], r.versions[c] ?? r.arrival]), values.n, sorted(values.s), mapped(values.m), numbers(values.doc), values.part ?? values.parent ?? null, r.restarted]
    const confirmed = [...kept].flatMap(([id, r]) => {
      const m = JSON.parse(r.mofu as string)
      const was = r.pending ? m.was : { ...m, arrival: r.arrival, values: db.prepare(`select ${columns} from ${t} where id = ?`).get(id) }
      return was ? [[id, ...meta(was, was.values)]] : []
    })
    const theirs = [...dev.confirmed[t]].map(([id, r]: [string, ModelRow]) => [id, r.gens, r.arrival, r.a.value, r.a.ver, r.b.value, r.b.ver, r.n, r.s, r.m, merge([], r.doc), r.partition ?? r.parent?.key ?? null, r.restarted])
    const byId = (x: unknown[], y: unknown[]) => (x[0]! < y[0]! ? -1 : 1)
    assert.deepEqual(plain(confirmed.sort(byId)), plain(theirs.sort(byId)), 'what is confirmed')
    const pending = new Set(dev.outbox.filter((o) => o.table === t).map((o) => o.key))
    for (const [id, r] of kept) {
      const [seen, was] = [dev.visible()[t].get(id), dev.confirmed[t].get(id)]
      // One deleted as the row it follows was has no operation of its own.
      assert.equal(!!r.pending, pending.has(id) || !seen, `${id} is pending`)
      assert.equal(r.arrival, seen && was && was.gens.includes(seen.gens[0]!) ? was.arrival : null, `the arrival of ${id}`)
    }
  }

  private same(twin: Twin, dev: Model, restored = false) {
    const { db } = twin
    if (!this.world.socks[this.twins.indexOf(twin)]!.open) twin.session = undefined
    const ops = db.prepare('select seq, "table", op from mofu_outbox order by seq').all().map((r) => {
      const o = JSON.parse(r.op as string)
      // What was put by of a document is not compared here, but where it is sent. What was sent of it is kept.
      for (const [c, w] of Object.entries(o.payloads ?? {}) as [string, { payload?: string }][]) w.payload = o.sent?.[c]?.payload
      return twin.op({ seq: r.seq, table: r.table, ...o } as Operation, numbers)
    })
    const clean = (x: unknown) => JSON.parse(JSON.stringify(x), (_, v) => (v === null ? undefined : v))
    assert.deepEqual(clean(ops), clean(dev.outbox.map(modelOp)), 'the outbox')
    for (const t of ['t', 'm', 'c'] as const) this.sameRows(twin, dev, t)
    if (restored) twin.kept.clear(), [...dev.wanted].forEach((p) => { const x = { actor: ACTOR, table: 'm', partition: p }; twin.kept.set(JSON.stringify(x), x) })
    const parts = db.prepare('select * from mofu_partitions order by "partition"').all()
    const ranges = (of: [string, unknown][]) => of.filter(([, r]) => (r as unknown[]).length > 0).sort(([x], [y]) => (x < y ? -1 : 1))
    assert.deepEqual(ranges(parts.map((p) => [JSON.parse(p.partition as string), JSON.parse(p.ranges as string)])), ranges([...dev.ranges].map(([p, rs]) => [p, rs.map((r) => [r.after, r.through])])), 'the ranges held')
    assert.deepEqual([...twin.device.held.values()].map((p) => p.partition).sort(), [...dev.wanted].sort(), 'what is wanted')
    assert.deepEqual(db.prepare('select "key" from mofu_asked order by "key"').all().map((r) => JSON.parse(r.key as string)[0]), [...dev.fetching].sort(), 'what is to be fetched')
    assert.deepEqual(twin.told, dev.told.filter(([, outcome]) => outcome !== 'applied'), 'what the app was told')
    const a = db.prepare('select * from mofu_actors').get()
    if (a) assert.deepEqual([a.id, a.cursor, a.seen, a.sent, a.last_batch, JSON.parse(a.own as string)], [dev.actorId === null ? null : String(dev.actorId), dev.cursor, dev.seen, dev.sent, dev.lastBatch, dev.own.map((o) => [o.after, o.version, o.through])], 'where it stands')
    else assert.deepEqual([dev.actorId, dev.outbox.length], [null, 0])
    assert.deepEqual(db.prepare('select client, seq, quiet from mofu_client').get(), Object.assign(Object.create(null), { client: String(dev.id), seq: dev.lastSeq, quiet: 0 }))
  }
}
const part = (partition: string) => ({ actor: ACTOR, table: 'm', partition })
/** Letting go of what is not the head, and keeping that, is a thing a device may do and this one does not. What is relayed is not the device's to keep, and nothing added to a counter is no write. */
export const has = (s: Step) => serverHas(s) && !['letGo', 'present', 'shout', 'serverShout'].includes(s.do) && !(s.do === 'add' && s.amount === 0)
