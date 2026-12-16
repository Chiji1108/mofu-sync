import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import type { Change as Sent, Changes, Operation } from '@mofu-sync/server'
import { additive, type Change, type Contract, type Device as Model, type Down, type Op, type Row as ModelRow, type Up } from '../../model/src/model.ts'
import { World, type Step } from '../../model/src/world.ts'
import { copyOf } from '../../server/test/node.ts'
import { has, manifest } from '../../server/test/beside.ts'
import { ClientUnconfirmed, Device, type Outcome, type Session } from '../src/index.ts'
import { nodeDatabase } from './node.ts'

// The client beside the model. Each device of the world has another at its side, on SQLite. It is written to as an app
// writes, is sent what the model's is sent, and after each step the two must hold the same, send the same and have told
// the app the same.

const ACTOR = 'w'
const tables = manifest.tables.map((t) => ({ ...t, actor: 'workspace' }))

class Twin {
  db = new DatabaseSync(':memory:')
  device!: Device
  session?: Session
  told: [number, string][] = []
  discarded = 0
  /** The model counts its generations; the client's are random. Each by the other. */
  mine = new Map<number, string>()
  theirs = new Map<string, number>()
  copy?: DatabaseSync
  contract: Contract = { family: 0, level: 0 }
  client: number

  constructor(client: number) {
    this.client = client
    this.db.exec('create table t (id text primary key not null, a integer not null, b integer, n integer not null, workspace text, draft text) without rowid')
  }
  async start() {
    this.session = undefined
    this.device = new Device(nodeDatabase(() => this.db), { tables, contract: JSON.stringify(this.contract), manifest: JSON.stringify(this.contract) })
    this.tell(await this.device.start(String(this.client), (old) => additive(JSON.parse(old), this.contract)))
  }
  tell(outcomes: Outcome[]) {
    for (const { op, result, reason } of outcomes) {
      this.told.push([op.seq, result])
      if (reason === undefined && result !== 'applied' && this.handing) this.discarded++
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
  op(o: Operation): object {
    const at = { seq: o.seq, key: o.key[0], gen: this.back(o.gen) }
    if (o.kind === 'delete') return { ...at, kind: 'delete' }
    if (o.kind === 'insert') return { ...at, kind: 'insert', a: o.values.a, b: o.values.b, n: o.values.n, after: o.after && this.back(o.after), seen: o.seen }
    const [[col, w] = []] = Object.entries(o.values ?? {})
    if (w) return { ...at, kind: 'set', col, value: w.value, base: w.base, on: w.on }
    return { ...at, kind: 'add', amount: o.amounts!.n!.amount, on: o.amounts!.n!.on }
  }
}
const modelOp = ({ seq, key, gen, ...o }: Op): object => {
  const at = { seq, key, gen, kind: o.kind }
  if (o.kind === 'insert') return { ...at, a: o.a, b: o.b, n: o.n, after: o.after, seen: o.seen }
  if (o.kind === 'set') return { ...at, col: o.col, value: o.value, base: o.base, on: o.on }
  return o.kind === 'add' ? { ...at, amount: o.amount, on: o.on } : at
}
const plain = (x: unknown) => JSON.parse(JSON.stringify(x))

const wire = (c: Change, gen: (g: number) => string): Sent => {
  const at = { table: 't', key: [c.key], gen: gen(c.gen) }
  if (c.kind === 'delete') return { ...at, kind: 'delete' }
  if (c.kind === 'insert') {
    const { row: r } = c
    const versions = Object.fromEntries((['a', 'b'] as const).filter((x) => r[x].ver !== r.arrival).map((x) => [x, r[x].ver]))
    return { ...at, kind: 'insert', arrival: r.arrival, gens: r.gens.slice(1).map(gen), values: { id: c.key, a: r.a.value, b: r.b.value, n: r.n }, versions, restarted: r.restarted as Record<string, number> }
  }
  const values: Record<string, number | null> = {}
  const versions: Record<string, number> = {}
  for (const x of ['a', 'b'] as const) if (c[x]) (values[x] = c[x]!.value), (versions[x] = c[x]!.ver)
  if (c.n !== undefined) values.n = c.n
  return { ...at, kind: 'update', gens: c.coalesced === undefined ? undefined : [gen(c.coalesced)], values, versions, restarted: c.restarted && { [c.restarted.col]: c.restarted.gen } }
}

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
    for (const [d, twin] of this.twins.entries()) this.same(twin, world.devices[d]!)
  }

  private async follow(s: Step & { d: number }, twin: Twin, dev: Model, down: Down | undefined, was: { up: number; unconfirmed: boolean }) {
    const { db } = twin
    const sock = this.world.socks[s.d]!
    const sentNow = (type: string) => sock.up.findLast((m) => m.type === type)
    switch (s.do) {
      case 'insert':
        db.prepare('insert into t (id, a, b, n, workspace) select ?, ?, ?, ?, ? where not exists (select 1 from t where id = ?)').run(s.key, s.a, s.b, s.n, ACTOR, s.key)
        break
      case 'set':
        db.prepare(`update t set ${s.col} = ? where id = ?`).run(s.value, s.key)
        break
      case 'add':
        db.prepare('update t set n = n + ? where id = ?').run(s.amount, s.key)
        break
      case 'delete':
        db.prepare('delete from t where id = ?').run(s.key)
        break
      case 'connect':
      case 'reopen': {
        const hello = sock.open ? sentNow('hello') : undefined
        if (!hello || (s.do === 'connect' && twin.session)) break
        const opened = await twin.device.open(ACTOR)
        twin.session = opened.session
        const h = hello as Extract<Up, { type: 'hello' }>
        assert.deepEqual(opened.hello, { type: 'hello', contract: JSON.stringify(h.contract), client: String(h.client), actor: h.actor === null ? null : String(h.actor), cursor: h.cursor, syncedIdentity: h.actor === null ? null : String(h.syncedIdentity) })
        break
      }
      case 'push': {
        if (!sock.open || !twin.session) break
        const pushed = await twin.device.push(twin.session)
        const p = sock.up[was.up] as Extract<Up, { type: 'push' }> | undefined
        assert.equal(!!pushed, !!p, 'whether there was something to push')
        if (pushed && p) {
          this.pushed++
          assert.deepEqual(plain({ batch: pushed.batch, ops: pushed.ops.map((o) => twin.op(o)) }), plain({ batch: p.batch, ops: p.ops.map(modelOp) }))
        }
        break
      }
      case 'deviceReads': {
        if (!down || !twin.session) break
        if (down.type === 'incompatible') break
        if (down.type === 'welcome') {
          const found = await twin.device.welcome(twin.session, { type: 'welcome', actor: String(down.actor), identity: String(dev.identity), version: 0, lastBatch: down.lastBatch, fullResync: down.fullResync }).then(() => false, (e) => {
            if (e instanceof ClientUnconfirmed) return true
            throw e
          })
          assert.equal(found, dev.unconfirmed)
          break
        }
        assert.equal(down.type, 'line')
        const m = down as Extract<Down, { type: 'line' }>
        // In as many parts as there are changes.
        const all = m.changes.map((c) => wire(c, (g) => twin.gen(g)))
        twin.handing = m.after === undefined
        for (const c of all.slice(0, -1)) assert.equal(await twin.device.receive(twin.session, { type: 'changes', changes: [c], after: m.after, version: 0, more: true }), undefined)
        const last: Changes = { type: 'changes', changes: all.slice(-1), after: m.after, version: m.version, caughtUp: m.caughtUp, batch: m.batch, results: m.results as Changes['results'] }
        twin.tell((await twin.device.receive(twin.session, last))!.outcomes)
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
        twin.tell(await twin.device.startAsNewClient(String(dev.id)))
        twin.handing = false
        break
    }
    // Its generation was made by the trigger.
    for (const o of dev.outbox) {
      if (o.kind !== 'insert' || twin.mine.has(o.gen)) continue
      const made = twin.db.prepare(`select op ->> '$.gen' as gen from mofu_outbox where seq = ?`).get(o.seq)!.gen as string
      twin.mine.set(o.gen, made)
      twin.theirs.set(made, o.gen)
    }
  }
  pushed = 0

  private same(twin: Twin, dev: Model) {
    const { db } = twin
    if (!this.world.socks[this.twins.indexOf(twin)]!.open) twin.session = undefined
    const ops = db.prepare('select seq, "table", op from mofu_outbox order by seq').all().map((r) => {
      const o = JSON.parse(r.op as string)
      return twin.op({ seq: r.seq, table: r.table, ...o } as Operation)
    })
    const clean = (x: unknown) => JSON.parse(JSON.stringify(x), (_, v) => (v === null ? undefined : v))
    assert.deepEqual(clean(ops), clean(dev.logged().map(modelOp)), 'the outbox')
    const sees = [...dev.visible().t].sort(([x], [y]) => (x < y ? -1 : 1))
    assert.deepEqual(plain(db.prepare('select id, a, b, n from t order by id').all()), sees.map(([id, r]) => ({ id, a: r.a.value, b: r.b.value, n: r.n })), 'what the app sees')
    const kept = new Map(db.prepare('select json_extract(\'["\' || replace("key", \'\'\'\', \'\') || \'"]\', \'$[0]\') as id, arrival, pending, mofu from mofu_rows').all().map((r) => [r.id as string, r]))
    const meta = (r: { gens: string[]; arrival: number | null; versions: Record<string, number>; restarted: object }, values: Record<string, unknown>) => [r.gens.map((g) => twin.back(g)), r.arrival, ...(['a', 'b'] as const).flatMap((c) => [values[c], r.versions[c] ?? r.arrival]), values.n, r.restarted]
    const confirmed = [...kept].flatMap(([id, r]) => {
      const m = JSON.parse(r.mofu as string)
      const was = r.pending ? m.was : { ...m, arrival: r.arrival, values: db.prepare('select a, b, n from t where id = ?').get(id) }
      return was ? [[id, ...meta(was, was.values)]] : []
    })
    const theirs = [...dev.confirmed.t].map(([id, r]: [string, ModelRow]) => [id, r.gens, r.arrival, r.a.value, r.a.ver, r.b.value, r.b.ver, r.n, r.restarted])
    const byId = (x: unknown[], y: unknown[]) => (x[0]! < y[0]! ? -1 : 1)
    assert.deepEqual(plain(confirmed.sort(byId)), plain(theirs.sort(byId)), 'what is confirmed')
    const pending = new Set(dev.outbox.map((o) => o.key))
    for (const [id, r] of kept) {
      assert.equal(!!r.pending, pending.has(id), `${id} is pending`)
      const [seen, was] = [dev.visible().t.get(id), dev.confirmed.t.get(id)]
      assert.equal(r.arrival, seen && was && was.gens.includes(seen.gens[0]!) ? was.arrival : null, `the arrival of ${id}`)
    }
    assert.deepEqual(twin.told, dev.told.map(([seq, outcome]) => [seq, outcome]), 'what the app was told')
    const a = db.prepare('select * from mofu_actors').get()
    if (a) assert.deepEqual([a.id, a.cursor, a.seen, a.sent, a.last_batch], [dev.actorId === null ? null : String(dev.actorId), dev.cursor, dev.seen, dev.sent, dev.lastBatch], 'where it stands')
    else assert.deepEqual([dev.actorId, dev.outbox.length], [null, 0])
    assert.deepEqual(db.prepare('select client, seq, quiet from mofu_client').get(), Object.assign(Object.create(null), { client: String(dev.id), seq: dev.lastSeq, quiet: 0 }))
  }
}
export { has }
