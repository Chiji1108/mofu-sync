import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import fc from 'fast-check'
import type { Change, Connection, Value } from '../src/index.ts'
import { nodeSql } from './node.ts'
import { ways, type Way } from './ways.ts'

// Whether each way of `ways.ts` is right. The app writes while a device is being sent parts, at every place between two
// of them. Whenever the device takes something in, it must hold what the actor held at the version it is told, to the
// column and its version: one moment, whichever way it was sent.

const manifest = { actor: 'w', tables: [{ name: 't', key: ['id'], paged: false, columns: [
  { name: 'id', type: 'text' as const, nullable: false, representation: 'value' as const },
  { name: 'a', type: 'integer' as const, nullable: false, representation: 'value' as const },
  { name: 'b', type: 'integer' as const, nullable: false, representation: 'value' as const },
] }] }

type Held = { gen: string; values: Record<string, Value>; versions: Record<string, number>; version: number }

/** A device. `strict` is one with no rule for parts but to join them: what it is sent must be one account, each row once. */
class Taker {
  rows = new Map<string, Held>()
  cursor: number | null = null
  aside: (Change & { version?: number })[] = []
  inbox: string[] = []
  views = 0
  line!: Connection
  /** The actor closed the socket: it is to connect again. */
  closed = false
  way: Way
  id: string
  constructor(way: Way, id: string) {
    this.way = way
    this.id = id
  }
  connect() {
    this.aside = []
    this.inbox = []
    this.closed = false
    const line: Connection = { client: this.id, identity: 'x', place: null, send: (m) => void (this.line === line && this.inbox.push(m)), close: () => void (this.line === line && (this.closed = true)) }
    this.line = line
  }
  /** Reads one message. Says whether it asks for the next, and the version it now stands at if it took something in. */
  read(): { next: boolean; at?: number } | undefined {
    const m = JSON.parse(this.inbox.shift()!)
    if (m.type !== 'changes') return undefined
    this.aside.push(...m.changes)
    if (m.more) return { next: true }
    if (m.after === undefined) this.rows.clear()
    else assert.equal(m.after, this.cursor, 'it follows on from where the device is')
    const strict = this.way === 'still'
    const had = new Set<string>()
    for (const c of this.aside) {
      const key = c.key[0] as string
      const row = this.rows.get(key)
      if (strict) {
        assert.ok(!had.has(`${key}/${c.gen}`), 'a row is said once')
        had.add(`${key}/${c.gen}`)
        // A row made again is told before or after the delete of the one before it.
        if (c.kind !== 'insert') assert.ok(row, 'and nothing is said of one it does not have')
      }
      if (this.way === 'log' && row && c.version! <= row.version) continue
      if (c.kind === 'delete') {
        if (row?.gen === c.gen) this.rows.delete(key)
      } else if (c.kind === 'insert') this.rows.set(key, { gen: c.gen, values: c.values, versions: { ...c.versions }, version: c.version ?? 0 })
      else if (row) Object.assign(row.values, c.values), Object.assign(row.versions, c.versions), (row.version = c.version ?? 0)
      else assert.equal(this.way, 'log')
    }
    this.aside = []
    this.views++
    this.cursor = m.version
    return { next: !!m.next, at: m.version }
  }
  get held() {
    return [...this.rows].map(([k, r]) => [k, r.gen, r.values, r.versions]).sort((x, y) => (x[0]! < y[0]! ? -1 : 1))
  }
}

const key = fc.constantFrom('p', 'q', 'r', 's', 'u')
const write = fc.oneof(
  fc.record({ do: fc.constant('put' as const), key, a: fc.integer({ min: 0, max: 3 }) }),
  fc.record({ do: fc.constant('b' as const), key, a: fc.integer({ min: 0, max: 3 }) }),
  fc.record({ do: fc.constant('delete' as const), key }),
)
const step = fc.oneof(
  { weight: 5, arbitrary: fc.record({ do: fc.constant('write' as const), writes: fc.array(write, { minLength: 1, maxLength: 4 }) }) },
  { weight: 5, arbitrary: fc.record({ do: fc.constant('read' as const), d: fc.nat(1) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('connect' as const), d: fc.nat(1) }) },
  { weight: 1, arbitrary: fc.constant({ do: 'restart' as const }) },
)
const runs = Number(process.env.RUNS ?? 1500)

for (const way of Object.keys(ways) as Way[]) {
  for (const [partBytes, keep] of way === 'log' || way === 'keys' ? [[1, 1e6], [250, 1e6], [1, 3], [250, 1], [1e6, 1]] as const : [[1, 1e6], [250, 1e6]] as const) {
    test(`${way}, in parts of ${partBytes}${keep < 1e6 ? `, with ${keep} entries kept` : ''}: what the device takes in is what the actor held at one moment`, () => {
      let between = 0
      fc.assert(fc.property(fc.array(step, { minLength: 5, maxLength: 60, size: 'max' }), (list) => {
        const db = new DatabaseSync(':memory:')
        db.exec('create table t (id text primary key not null, a integer not null, b integer not null)')
        const sql = nodeSql(db)
        const wake = () => {
          const c = new ways[way]({ sql, manifest, partBytes, keep, newActorId: () => 'a', now: () => 0 })
          c.start(1)
          return c
        }
        let core = wake()
        const states = new Map<number, unknown>()
        const note = () => {
          const rows = [...core.changes(null)].map(({ change: c }) => [c.key[0], c.gen, (c as any).values, (c as any).versions ?? {}])
          states.set(core.version, rows.sort((x, y) => ((x[0] as string) < (y[0] as string) ? -1 : 1)))
        }
        note()
        const devices = [new Taker(way, 'c'), new Taker(way, 'd')]
        const connect = (d: Taker) => {
          core.closed(d.line)
          d.connect()
          core.hello(d.line, { type: 'hello', contract: '', client: d.id, actor: d.cursor === null ? null : 'a', cursor: d.cursor, syncedIdentity: 'x' })
        }
        for (const d of devices) d.connect(), connect(d)
        const read = (d: Taker) => {
          if (d.closed) connect(d)
          if (d.inbox.length === 0) return false
          const r = d.read()
          if (r?.at !== undefined) assert.deepEqual(d.held, states.get(r.at), `at ${r.at}`)
          if (r?.next) core.next(d.line)
          return true
        }
        let gen = 0
        for (const s of list) {
          if (s.do === 'connect') connect(devices[s.d]!)
          if (s.do === 'read') read(devices[s.d]!)
          if (s.do === 'restart') {
            core = wake()
            for (const d of devices) if (!d.closed) core.resume(d.line)
          }
          if (s.do === 'write') {
            if (devices.some((d) => d.line.place)) between++
            core.transaction(() => {
              for (const w of s.writes) {
                const there = db.prepare('select 1 from t where id = ?').get(w.key)
                if (w.do === 'delete') there && core.delete('t', [w.key])
                else if (!there) core.insert('t', { id: w.key, a: w.a, b: 0 }, `g${gen++}`)
                else core.update('t', [w.key], w.do === 'put' ? { a: w.a } : { b: w.a })
              }
            })
            note()
          }
        }
        // Once the app writes no more, it ends.
        for (const d of devices) {
          for (let n = 0; read(d); n++) assert.ok(n < 2000, 'it never ends')
          assert.deepEqual([d.cursor, d.held], [core.version, states.get(core.version)])
        }
        if (way === 'still') assert.equal(db.prepare('select count(*) as n from mofu_kept').get()!.n, 0, 'no copy is left')
      }), { numRuns: runs })
      if (partBytes < 1e6) assert.ok(between > runs / 10, 'writes were made between two parts')
    })
  }
}
