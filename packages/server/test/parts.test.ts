import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import fc from 'fast-check'
import { Core, type Change, type Connection, type Operation, type Value } from '../src/index.ts'
import { nodeSql } from './node.ts'

// What is sent in parts. The app and the devices write while devices are being sent parts, between any two of them; devices
// stop asking, deletes expire, the actor sleeps. Whenever a device takes something in, it must hold what the actor held at
// the version it is told, to the column and its version, though it has no rule for parts but to join them.

const value = (name: string, type: 'text' | 'integer') => ({ name, type, nullable: false, representation: 'value' as const })
const manifest = { actor: 'w', tables: [{ name: 't', key: ['id'], paged: false, columns: [value('id', 'text'), value('a', 'integer'), value('b', 'text'), { ...value('n', 'integer'), representation: 'counter' as const }] }] }

type Held = { gen: string; values: Record<string, Value>; versions: Record<string, number> }

class Taker {
  rows = new Map<string, Held>()
  cursor: number | null = null
  aside: Change[] = []
  inbox: string[] = []
  line!: Connection
  closed = false
  id: string
  /** It may push from its first view on this socket, however far behind that is. */
  caughtUp = false
  votes = 0
  sent?: { type: 'push'; batch: number; ops: Operation[] }
  /** When the batch was first sent, and before when the actor has forgotten its answers. */
  sentAt = 0
  forgotten = 0
  pushedHere = false
  seq = 0
  constructor(id: string) {
    this.id = id
  }
  connect(core: Core) {
    if (this.line) core.closed(this.line)
    this.aside = []
    this.inbox = []
    this.closed = this.caughtUp = this.pushedHere = false
    const line: Connection = { client: this.id, identity: 'x', place: null, send: (m) => void (this.line === line && this.inbox.push(JSON.stringify(m))), close: () => void (this.line === line && (this.closed = true)) }
    this.line = line
    core.hello(line, { type: 'hello', contract: '', client: this.id, account: 'x', actor: this.cursor === null ? null : 'a', cursor: this.cursor, syncedIdentity: 'x' })
  }
  /** Reads one message. Says whether it asks for the next, and the version it now stands at if it took something in. */
  read(): { next: boolean; at?: number } {
    const m = JSON.parse(this.inbox.shift()!)
    if (m.type !== 'changes') return { next: false }
    this.aside.push(...m.changes)
    if (m.more) return { next: true }
    if (m.after === undefined) this.rows.clear()
    else assert.equal(m.after, this.cursor, 'it follows on from where the device is')
    const had = new Set<string>()
    for (const c of this.aside) {
      const key = c.key[0] as string
      const row = this.rows.get(key)
      assert.ok(!had.has(`${key}/${c.gen}`), 'a row is said once')
      had.add(`${key}/${c.gen}`)
      if (c.kind === 'insert') {
        assert.ok(!row, 'a row that is made is one it does not have')
        this.rows.set(key, { gen: c.gen, values: c.values, versions: { ...c.versions } })
        continue
      }
      assert.equal(row?.gen, c.gen, 'nothing is said of a row it does not have')
      if (c.kind === 'delete') this.rows.delete(key)
      else Object.assign(row!.values, c.values), Object.assign(row!.versions, c.versions)
    }
    this.aside = []
    this.cursor = m.version
    if (m.caughtUp) this.caughtUp = true
    if (m.batch && this.sent && m.batch.number >= this.sent.batch) {
      assert.ok(m.batch.version <= m.version, 'a batch is confirmed once what it wrote is here')
      if (m.results) assert.deepEqual(m.results, this.sent.ops.map((o) => [o.seq, 'applied']))
      else assert.ok(this.sentAt < this.forgotten, 'only an answer long past is forgotten')
      this.votes += this.sent.ops.length
      this.sent = undefined
    }
    return { next: false, at: m.version }
  }
  /** One vote more, in a batch that stays the same until it is confirmed. */
  push(core: Core, now: number): boolean {
    const row = this.rows.get('votes')
    if (!this.caughtUp || !row || this.closed || (this.sent && this.pushedHere)) return false
    if (!this.sent) this.sentAt = now
    this.sent ??= { type: 'push', batch: ++this.seq, ops: [{ seq: this.seq, table: 't', key: ['votes'], gen: row.gen, kind: 'update', amounts: { n: { amount: 1 } } }] }
    this.pushedHere = true
    core.push(this.line, this.sent)
    return true
  }
  get held() {
    return [...this.rows].map(([k, r]) => [k, r.gen, r.values, r.versions]).sort((x, y) => (x[0]! < y[0]! ? -1 : 1))
  }
}

const key = fc.constantFrom('p', 'q', 'r', 's', 'u')
const a = fc.integer({ min: 0, max: 3 })
/** What a string's length, its characters and its bytes all count differently. */
const texts = ['x', '日本語', '👩‍💻', '"\n\u0000é']
const write = fc.oneof(fc.record({ do: fc.constantFrom('a' as const, 'b' as const), key, a }), fc.record({ do: fc.constant('delete' as const), key, a }))
const d = fc.nat(2)
const step = fc.oneof(
  { weight: 5, arbitrary: fc.record({ do: fc.constant('write' as const), writes: fc.array(write, { minLength: 1, maxLength: 4 }) }) },
  { weight: 6, arbitrary: fc.record({ do: fc.constant('read' as const), d }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constant('push' as const), d }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('connect' as const), d }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('wake' as const), kept: fc.boolean() }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('wait' as const), ms: fc.constantFrom(10, 60) }) },
)
const runs = Number(process.env.RUNS ?? 1500)

for (const [partBytes, copiesMaxBytes] of [[1, undefined], [250, undefined], [1, 300]] as const) {
  test(`in parts of ${partBytes}${copiesMaxBytes ? `, with ${copiesMaxBytes} bytes of copies at most` : ''}: what a device takes in is what the actor held at one moment, and it may write from the first`, () => {
    const seen = { between: 0, behind: 0, copied: 0, lapsed: 0, left: 0, over: 0, forgotten: 0 }
    fc.assert(fc.property(fc.array(step, { minLength: 5, maxLength: 80, size: 'max' }), (list) => {
      const db = new DatabaseSync(':memory:')
      db.exec('create table t (id text primary key not null, a integer not null, b text not null, n integer not null default 0)')
      const sql = nodeSql(db)
      let now = 0
      const wake = () => {
        const c = new Core({ sql, manifest, partBytes, copiesMaxBytes, partTimeout: 100, newActorId: () => 'a', now: () => now })
        c.start()
        return c
      }
      let core = wake()
      const states = new Map<number, unknown>()
      const note = () => {
        const rows = [...core.changes(null)].map(({ change: c }) => [c.key[0], c.gen, (c as any).values, (c as any).versions ?? {}])
        states.set(core.version, rows.sort((x, y) => ((x[0] as string) < (y[0] as string) ? -1 : 1)))
      }
      const copies = () => db.prepare('select count(*) as n, coalesce(sum(length(cast(row as blob))), 0) as bytes from mofu_copies').get() as { n: number; bytes: number }
      core.insert('t', { id: 'votes', a: 0, b: '', n: 0 }, 'votes')
      note()
      const devices = ['c', 'd', 'e'].map((id) => new Taker(id))
      for (const d of devices) d.connect(core)
      const read = (d: Taker) => {
        if (d.closed) d.connect(core)
        if (d.inbox.length === 0) return false
        const { next, at } = d.read()
        if (at !== undefined) assert.deepEqual(d.held, states.get(at), `at ${at}`)
        if (next) core.next(d.line)
        return true
      }
      const push = (d: Taker) => {
        const behind = d.line.place !== null || d.inbox.length > 0
        if (!d.push(core, now)) return
        if (behind) seen.behind++
        note()
      }
      let gen = 0
      for (const s of list) {
        if (s.do === 'connect') devices[s.d]!.connect(core)
        if (s.do === 'read') read(devices[s.d]!)
        if (s.do === 'push') push(devices[s.d]!)
        if (s.do === 'wake') {
          // Its connections were kept, or were lost as it stopped.
          if (!s.kept) {
            if (copies().n > 0) seen.left++
            for (const d of devices) d.closed = true
          }
          core = wake()
          core.resume(devices.filter((d) => !d.closed).map((d) => d.line))
          if (!s.kept) assert.equal(copies().n, 0, 'nothing is kept for those who are gone')
        }
        if (s.do === 'wait') {
          now += s.ms
          const open = devices.filter((d) => !d.closed).length
          const before = db.prepare('select count(*) as n from mofu_tombstones').get()!.n as number
          core.lapse()
          core.expire(now - 30)
          for (const d of devices) d.forgotten = now - 30
          seen.lapsed += open - devices.filter((d) => !d.closed).length
          seen.forgotten += before - (db.prepare('select count(*) as n from mofu_tombstones').get()!.n as number)
        }
        if (s.do === 'write') {
          if (devices.some((d) => d.line.place)) seen.between++
          const open = devices.filter((d) => !d.closed).length
          core.transaction(() => {
            for (const w of s.writes) {
              const there = db.prepare('select 1 from t where id = ?').get(w.key)
              if (w.do === 'delete') there && core.delete('t', [w.key])
              else if (!there) core.insert('t', { id: w.key, a: w.a, b: texts[w.a]!, n: 0 }, `g${gen++}`)
              else core.update('t', [w.key], w.do === 'a' ? { a: w.a } : { b: texts[w.a]! })
            }
          })
          seen.over += open - devices.filter((d) => !d.closed).length
          note()
        }
        const kept = copies()
        assert.equal((core as unknown as { copies: { bytes: number } }).copies.bytes, kept.bytes, 'what is counted is what is there')
        if (kept.n > 0) seen.copied++
        // Looked at as the app writes, which is when more is kept. More is kept only for one device alone: it is the last, and is not closed.
        if (copiesMaxBytes && s.do === 'write') assert.ok(kept.bytes <= copiesMaxBytes || (core as unknown as { copies: { readers: Set<unknown> } }).copies.readers.size === 1)
      }
      // Once no one writes, each has everything, and each of its writes was applied once.
      for (let round = 0; round < 3; round++) {
        for (const d of devices) {
          for (let n = 0; read(d); n++) assert.ok(n < 2000, 'it never ends')
          if (d.sent) push(d)
        }
      }
      for (const d of devices) assert.deepEqual([d.cursor, d.held, d.sent], [core.version, states.get(core.version), undefined])
      assert.equal(db.prepare("select n from t where id = 'votes'").get()!.n, devices.reduce((n, d) => n + d.votes, 0))
      assert.equal(copies().n, 0, 'no copy is left')
    }), { numRuns: runs })
    console.log(JSON.stringify(seen))
    for (const [what, n] of Object.entries(seen)) if (what !== 'over' || copiesMaxBytes) assert.ok(n > runs / 100, `${what} was tried`)
  })
}

test('a device alone is never closed for the room its copies take, and of several the one furthest on stays', () => {
  const db = new DatabaseSync(':memory:')
  db.exec('create table t (id text primary key not null, a integer not null, b text not null, n integer not null default 0)')
  const core = new Core({ sql: nodeSql(db), manifest, partBytes: 2000, copiesMaxBytes: 1000, partTimeout: 1e9, newActorId: () => 'a', now: () => 0 })
  core.start()
  const rows = 200
  core.transaction(() => void Array.from({ length: rows }, (_, i) => core.insert('t', { id: `r${String(i).padStart(3, '0')}`, a: 0, b: 'x'.repeat(100), n: 0 }, `g${i}`)))
  const [first, second] = ['c', 'd'].map((id) => new Taker(id))
  first!.connect(core)
  // The first is a part ahead when the second begins.
  while (!first!.read().next);
  core.next(first!.line)
  second!.connect(core)
  // Every row is written over: far more is to be kept than there is room for.
  core.transaction(() => void Array.from({ length: rows }, (_, i) => core.update('t', [`r${String(i).padStart(3, '0')}`], { a: 1 })))
  assert.deepEqual([first!.closed, second!.closed], [false, true])
  for (let n = 0; n < 3; n++) {
    core.transaction(() => void core.update('t', ['r000'], { a: 2 + n }))
    while (first!.inbox.length) if (first!.read().next) core.next(first!.line)
  }
  assert.equal(first!.closed, false)
  assert.equal(first!.cursor, core.version)
  // The one that was closed begins again, alone now, and comes to the end too.
  second!.connect(core)
  while (second!.inbox.length) if (second!.read().next) core.next(second!.line)
  assert.deepEqual([second!.closed, second!.cursor], [false, core.version])
})
