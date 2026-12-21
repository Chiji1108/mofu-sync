import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import fc from 'fast-check'
import { Core, type Changes, type Connection, type Incompatible, type Push, type Welcome } from '@mofu-sync/server'
import { nodeSql } from '../../server/test/node.ts'
import { Device, type Session } from '../src/device.ts'
import { definitionOf, nodeDatabase } from './node.ts'

// The client against the server's core, with nothing between them but messages. What is sent in parts is sent while
// both sides write. Whenever a device takes something in, what is confirmed on it is what the actor held at that version.

const value = (name: string, type: 'text' | 'integer') => ({ name, type, nullable: false, representation: 'value' as const })
const manifest = { actor: 'w', tables: [{ name: 't', key: ['id'], paged: false, columns: [value('id', 'text'), value('a', 'integer'), value('b', 'text'), { ...value('n', 'integer'), representation: 'counter' as const }] }] }
const rowsOf = (db: DatabaseSync) => JSON.stringify(db.prepare('select id, a, b, n from t order by id').all())

class Phone {
  db = new DatabaseSync(':memory:')
  device!: Device
  session!: Session
  line?: Connection
  inbox: (Welcome | Incompatible | Changes)[] = []
  id: string
  constructor(id: string) {
    this.id = id
    this.db.exec('create table t (id text primary key not null, a integer not null, b text not null, n integer not null, workspace text)')
  }
  /** The app is opened: nothing is left of it but its database. */
  async start() {
    this.device = new Device(nodeDatabase(() => this.db), { identity: 'x', definitions: [definitionOf(manifest.tables, 'c')] })
    await this.device.start(this.id)
  }
  async connect(core: Core) {
    if (this.line) core.closed(this.line)
    const { session, hello } = await this.device.open('workspace/w')
    this.session = session
    this.inbox = []
    const line: Connection = { client: this.id, identity: 'x', place: null, send: (m) => void (this.line === line && this.inbox.push(JSON.parse(JSON.stringify(m)))), close: () => void (this.line === line && (this.line = undefined)) }
    this.line = line
    core.hello(line, hello)
  }
  /** Reads one message. Says the version it then stands at, where it took something in. */
  async read(core: Core): Promise<number | undefined> {
    const m = this.inbox.shift()
    if (!m || !this.line) return
    if (m.type === 'welcome') return void (await this.device.welcome(this.session, m))
    assert.equal(m.type, 'changes')
    if (m.type !== 'changes') return
    if (!(await this.device.receive(this.session, m))) return void core.next(this.line)
    return m.version
  }
  async push(): Promise<Push | undefined> {
    const p = this.line && (await this.device.push(this.session))
    return p && JSON.parse(JSON.stringify(p))
  }
  get confirmed() {
    const rows = this.db.prepare('select r.pending, r.mofu, t.id, t.a, t.b, t.n from mofu_rows r left join t on r."key" = quote(t.id)').all()
    return JSON.stringify(rows.flatMap((r) => {
      const was = r.pending ? JSON.parse(r.mofu as string).was?.values : { id: r.id, a: r.a, b: r.b, n: r.n }
      return was ? [was] : []
    }).sort((x, y) => (x.id < y.id ? -1 : 1)))
  }
}

const key = fc.constantFrom('p', 'q', 'r', 's')
const a = fc.integer({ min: 0, max: 5 })
const text = fc.constantFrom('x', '日本語', '👩‍💻', `"'\n`)
const write = fc.record({ what: fc.constantFrom('insert', 'a', 'b', 'n', 'delete'), key, a, text })
const d = fc.nat(2)
const step = fc.oneof(
  { weight: 3, arbitrary: fc.record({ do: fc.constant('server' as const), writes: fc.array(write, { minLength: 1, maxLength: 4 }) }) },
  { weight: 5, arbitrary: fc.record({ do: fc.constant('app' as const), d, writes: fc.array(write, { minLength: 1, maxLength: 3 }) }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constant('vote' as const), d, a }) },
  { weight: 10, arbitrary: fc.record({ do: fc.constant('read' as const), d }) },
  { weight: 5, arbitrary: fc.record({ do: fc.constant('push' as const), d }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('connect' as const), d }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('restart' as const), d }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('wait' as const), ms: fc.constantFrom(10, 60) }) },
)
const readFrom = (...devices: number[]) => devices.map(d => ({ do: 'read' as const, d }))
const runs = Number(process.env.RUNS ?? 500)

test('whatever is written while a device is sent parts, it holds what the actor held, and each change is applied once', async () => {
  const seen = { behind: 0, taken: 0, gone: 0, removed: 0 }
  await fc.assert(
    fc.asyncProperty(fc.array(step, { maxLength: 100, size: 'max' }), fc.constantFrom(1, 200), async (list, partBytes) => {
      const actor = new DatabaseSync(':memory:')
      actor.exec('create table t (id text primary key not null, a integer not null, b text not null, n integer not null)')
      let now = 0
      let made = 0
      const core = new Core({ sql: nodeSql(actor), manifest, now: () => now, newActorId: () => 'a1', partBytes, partTimeout: 100 })
      core.start()
      const at = new Map<number, string>()
      /** What the actor does, and what it then held. One push may be read by the device as of any version it makes. */
      const acts = (body: () => void) => (body(), void at.set(core.version, rowsOf(actor)))
      acts(() => core.transaction(() => {
        core.insert('t', { id: 'votes', a: 0, b: '', n: 0 }, 'g')
        for (const id of ['p', 'q', 'r', 's']) core.insert('t', { id, a: 0, b: '', n: 0 }, `g${id}`)
      }))
      const phones = ['1', '2', '3'].map((id) => new Phone(id))
      for (const p of phones) await p.start(), await p.connect(core)
      let votes = 0
      const read = async (p: Phone) => {
        const v = await p.read(core)
        if (v === undefined) return
        seen.taken++
        assert.equal(p.confirmed, at.get(v), `what is confirmed at ${v}`)
      }
      const push = async (p: Phone) => {
        const m = await p.push()
        if (!m) return false
        if (p.line!.place) seen.behind++
        acts(() => core.push(p.line!, m))
        return true
      }
      for (const s of list) {
        now++
        if (s.do === 'wait') {
          now += s.ms
          core.lapse()
          core.expire(now - 30)
        }
        else if (s.do === 'server') {
          acts(() => core.transaction(() => {
            for (const w of s.writes) {
              const there = actor.prepare('select 1 from t where id = ?').get(w.key)
              if (w.what === 'insert' ? there : !there) continue
              if (w.what === 'insert') core.insert('t', { id: w.key, a: w.a, b: w.text, n: w.a }, `s${made++}`)
              else if (w.what === 'delete') core.delete('t', [w.key])
              else if (w.what === 'n') core.update('t', [w.key], {}, { n: w.a })
              else core.update('t', [w.key], { [w.what]: w.what === 'a' ? w.a : w.text })
            }
          }))
        } else {
          const p = phones[s.d]!
          if (s.do === 'app') {
            for (const w of s.writes) {
              if (w.what === 'insert') p.db.prepare(`insert into t values (?, ?, ?, ?, 'w') on conflict (id) do update set a = excluded.a`).run(w.key, w.a, w.text, w.a)
              else if (w.what === 'delete') p.db.prepare('delete from t where id = ?').run(w.key)
              else if (w.what === 'n') p.db.prepare('update t set n = n + ? where id = ?').run(w.a, w.key)
              else p.db.prepare(`update t set ${w.what} = ? where id = ?`).run(w.what === 'a' ? w.a : w.text, w.key)
            }
          } else if (s.do === 'vote') votes += Number(p.db.prepare(`update t set n = n + ? where id = 'votes'`).run(s.a).changes) * s.a
          else if (s.do === 'read') await read(p)
          else if (s.do === 'push') await push(p)
          else if (s.do === 'connect') await p.connect(core)
          else await p.start(), await p.connect(core)
        }
      }
      for (const p of phones) if (!p.line) await p.connect(core)
      // Until nobody has anything to say.
      for (let quiet = false; !quiet; ) {
        quiet = true
        for (const p of phones) {
          if (p.inbox.length > 0) (quiet = false), await read(p)
          // A refused edit gets a reply at the same actor version.
          // Drain that message before deciding the device is quiescent.
          if (await push(p)) quiet = false
        }
      }
      for (const p of phones) {
        assert.equal(p.db.prepare('select count(*) as n from mofu_outbox').get()!.n, 0, 'everything was answered')
        assert.equal(rowsOf(p.db), rowsOf(actor), 'the app sees what the actor holds')
        for (const { outcome: { kind } } of await p.device.outcomes()) {
          assert.ok(kind === 'gone' || kind === 'removed', kind)
          seen[kind]++
        }
      }
      assert.equal(actor.prepare(`select n from t where id = 'votes'`).get()!.n, votes, 'each vote is counted once')
      assert.equal(actor.prepare('select count(*) as n from mofu_copies').get()!.n, 0, 'no copy is left')
    }),
    {
      numRuns: runs + 1,
      // A phone edits p while its initial snapshot is still arriving.
      // The actor already deleted p. Only the acknowledgement is left.
      examples: [[[
        { do: 'server', writes: [
          { what: 'delete', key: 'p', a: 0, text: 'x' },
          { what: 'delete', key: 's', a: 0, text: 'x' },
        ] },
        { do: 'connect', d: 2 },
        ...readFrom(0, 0, 0, 0, 0),
        { do: 'app', d: 0, writes: [{ what: 'insert', key: 'p', a: 0, text: 'x' }] },
        { do: 'restart', d: 1 },
        ...readFrom(0, 0, 2, 1, 2, 0, 1, 2, 1, 1, 2),
      ], 1]],
    },
  )
  console.log(JSON.stringify(seen))
  for (const [what, n] of Object.entries(seen)) assert.ok(n > runs / 100, `${what}: ${n}`)
})

test('an atomic transaction of the app\'s is applied all or none by the actor, and the device ends with what the actor holds', async () => {
  const actor = new DatabaseSync(':memory:')
  actor.exec('create table t (id text primary key not null, a integer not null, b text not null, n integer not null)')
  const core = new Core({ sql: nodeSql(actor), manifest, now: () => 0, newActorId: () => 'a1' })
  core.start()
  core.transaction(() => void core.insert('t', { id: 'p', a: 0, b: '', n: 0 }, 'gp'))
  const [one, two] = [new Phone('1'), new Phone('2')]
  const all = async (p: Phone) => {
    for (let m; (m = await p.push()); ) core.push(p.line!, m)
    while (p.inbox.length > 0) await p.read(core)
  }
  for (const p of [one, two]) await p.start(), await p.connect(core), await all(p)
  const insert = (tx: DatabaseSync, id: string) => tx.exec(`insert into t values ('${id}', 1, '', 0, 'w')`)

  // One deletes a row. The other has not been told, and writes to it in a transaction with two rows of its own.
  one.db.exec(`delete from t where id = 'p'`)
  await all(one)
  await two.device.atomic('workspace/w', async (tx: DatabaseSync) => {
    insert(tx, 'x')
    tx.exec(`update t set a = 5 where id = 'p'`)
    insert(tx, 'y')
  })
  two.db.exec(`insert into t values ('alone', 1, '', 0, 'w')`)
  assert.equal(JSON.parse(rowsOf(two.db)).length, 4)
  await all(two)
  // None of the three is applied, the write beside them is, and each that was not comes to the app with why.
  assert.equal(rowsOf(actor), JSON.stringify([{ id: 'alone', a: 1, b: '', n: 0 }]))
  assert.equal(rowsOf(two.db), rowsOf(actor))
  const why = 'another write of its transaction was not applied'
  assert.deepEqual((await two.device.outcomes()).map((o) => [o.key.id, o.outcome.kind, 'reason' in o.outcome ? o.outcome.reason : undefined]), [['x', 'rejected', why], ['p', 'gone', undefined], ['y', 'rejected', why]])

  // One that the actor applies reaches the other device as one change.
  await two.device.atomic('workspace/w', async (tx: DatabaseSync) => (insert(tx, 'x'), insert(tx, 'y')))
  await all(two)
  const told = one.inbox.filter((m) => m.type === 'changes').map((m) => m.changes.map((c) => c.key[0]))
  assert.deepEqual(told.at(-1), ['x', 'y'])
  await all(one)
  assert.deepEqual([rowsOf(one.db), rowsOf(two.db)], [rowsOf(actor), rowsOf(actor)])
})
