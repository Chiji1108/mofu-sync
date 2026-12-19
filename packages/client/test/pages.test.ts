import { test } from 'node:test'
import { HoldingDevice } from './held.ts'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import fc from 'fast-check'
import { Core, Rejected, type Ask, type Changes, type Connection, type Next, type Page, type Push, type Welcome } from '@mofu-sync/server'
import { nodeSql } from '../../server/test/node.ts'
import { Device, type Session } from '../src/device.ts'
import { definitionOf, nodeDatabase } from './node.ts'

// Partitions and pages, between the client and the server's core. Messages wait in both directions, and what is changed is
// sent in parts, so a request may find the actor sending them, and the page comes ahead of them. Whenever a device takes something in, it holds of each table
// what the actor held at that version within the ranges it says it has, and of its identity; and of the tables whose rows follow others
// (`part` has the key of the one followed), those that follow a row it holds.

const value = (name: string, type: 'text' | 'integer') => ({ name, type, nullable: false, representation: 'value' as const })
const columns = [value('id', 'text'), value('a', 'integer'), value('part', 'text')]
const tables = [
  { name: 'both', key: ['id'], columns, partitionBy: 'part', paged: true, parent: undefined },
  { name: 'parts', key: ['id'], columns, partitionBy: 'part', paged: false },
  { name: 'pages', key: ['id'], columns, paged: true },
  { name: 'whole', key: ['id'], columns, paged: false },
  { name: 'grandchildren', key: ['id'], columns, paged: false, parent: { table: 'children', by: ['part'] } },
  { name: 'children', key: ['id'], columns, paged: false, parent: { table: 'both', by: ['part'] } },
  { name: 'notes', key: ['id'], columns, paged: false, parent: { table: 'whole', by: ['part'] } },
]
const followed = (t: string) => tables.find((x) => x.name === t)!.parent?.table
const names = tables.map((t) => t.name)
const manifest = { actor: 'w', tables }
const create = (more = '') => names.map((t) => `create table ${t} (id text primary key not null, a integer not null, part text not null${more});`).join('')

type Held = { id: string; a: number; part: string; arrival: number; forAll: boolean }

class Phone {
  db = new DatabaseSync(':memory:')
  device!: HoldingDevice
  kept = new Map()
  session!: Session
  line?: Connection
  up: (Push | Ask | Next)[] = []
  down: (Welcome | Changes | Page)[] = []
  id: string
  identity: string
  constructor(id: string, identity: string) {
    this.id = id
    this.identity = identity
    this.db.exec(create(', workspace text'))
  }
  async start() {
    this.device = new HoldingDevice(nodeDatabase(() => this.db), { identity: this.identity, definitions: [definitionOf(tables, 'c')] })
    this.device.held = this.kept
    this.device.always = ['pages']
    await this.device.start(this.id)
  }
  async connect(core: Core) {
    if (this.line) core.closed(this.line)
    const { session, hello } = await this.device.open('workspace/w')
    Object.assign(this, { session, up: [], down: [] })
    const line: Connection = { client: this.id, identity: this.identity, place: null, send: (m) => void (this.line === line && this.down.push(JSON.parse(JSON.stringify(m)))), close: () => void (this.line === line && (this.line = undefined)) }
    this.line = line
    core.hello(line, hello)
  }
  async read(): Promise<'taken' | 'page' | undefined> {
    const m = this.down.shift()
    if (!m || !this.line) return
    if (m.type === 'welcome') return void (await this.device.welcome(this.session, m))
    if (m.type === 'page') return await this.device.page(this.session, m), 'page'
    if (await this.device.receive(this.session, m)) return 'taken'
    this.up.push({ type: 'next' })
  }
  /** What there is to say is on its way. */
  async say() {
    if (!this.line) return
    this.up.push(...(await this.device.asks(this.session)))
    const push = await this.device.push(this.session)
    if (push) this.up.push(push)
  }
  get cursor() {
    return this.db.prepare('select cursor from mofu_actors').get()?.cursor as number | null
  }
  ranges(table: string) {
    return this.db.prepare('select "partition", places, ranges from mofu_partitions where "table" = ?').all(table).map((r) => ({ partition: JSON.parse(r.partition as string) as string | null, wanted: this.device.isHeld({ actor: 'workspace/w', table, partition: JSON.parse(r.partition as string) }), places: JSON.parse(r.places as string) as object[], ranges: JSON.parse(r.ranges as string) as [number, number | null][] }))
  }
  confirmed(table: string) {
    return this.db.prepare(`select r.arrival, r.pending, r.mofu, t.id, t.a, t.part from mofu_rows r left join ${table} t on r."key" = quote(t.id) where r."table" = ?`).all(table).flatMap((r) => {
      const was = r.pending ? JSON.parse(r.mofu as string).was : { arrival: r.arrival, values: r }
      return was ? [[was.values.id, was.values.a, was.values.part, was.arrival]] : []
    }).sort((x, y) => (x[0] < y[0] ? -1 : 1))
  }
  /** What it should hold, of what the actor held. */
  expected(table: string, all: Record<string, Held[]>): (string | number)[][] {
    const rows = all[table]!
    const parent = followed(table)
    if (parent) {
      const there = new Set(this.expected(parent, all).map(([id]) => id))
      return rows.filter((r) => (r.forAll || this.identity === 'x') && there.has(r.part)).map((r) => [r.id, r.a, r.part, r.arrival])
    }
    const { partitionBy, paged } = tables.find((t) => t.name === table)! as { partitionBy?: string; paged: boolean }
    const ranges = this.ranges(table)
    const held = (r: Held) => (!partitionBy && !paged) || ranges.some((p) => p.partition === (partitionBy ? r.part : null) && p.ranges.some(([after, through]) => r.arrival > after && (through === null || r.arrival <= through)))
    return rows.filter((r) => (r.forAll || this.identity === 'x') && held(r)).map((r) => [r.id, r.a, r.part, r.arrival])
  }
}

const table = fc.constantFrom(...names, 'both', 'both', 'children', 'children', 'grandchildren')
const part = fc.constantFrom('x', 'y')
// The first few more often: they are the ones that are followed.
const id = fc.constantFrom(...'abcdefghijkl', ...'abcabc')
const a = fc.integer({ min: 0, max: 99 })
const write = fc.record({ what: fc.constantFrom('insert', 'insert', 'insert', 'update', 'delete', 'again'), table, id, a, part, of: fc.constantFrom(...'abc'), forAll: fc.integer({ min: 0, max: 3 }).map((n) => n > 0) })
  .map(({ of, ...w }) => ({ ...w, part: followed(w.table) ? of : w.part }))
const d = fc.nat(1)
const one = <T extends string>(name: T, weight: number, rest: object = {}) => ({ weight, arbitrary: fc.record({ do: fc.constant(name), ...rest }) })
const step = fc.oneof(
  one('server', 4, { writes: fc.array(write, { minLength: 1, maxLength: 8 }) }),
  one('app', 3, { d, writes: fc.array(write, { minLength: 1, maxLength: 2 }) }),
  one('want', 3, { d, table, part }), one('unwant', 1, { d, table, part }), one('older', 3, { d, table, part }), one('around', 3, { d, table, part, at: fc.integer({ min: 0, max: 40 }) }), one('fetch', 4, { d, table, id }),
  one('say', 6, { d }), one('serve', 10, { d }), one('read', 12, { d }),
  one('connect', 1, { d }), one('restart', 1, { d }), one('wait', 1, { ms: fc.constantFrom(10, 60) }),
) as fc.Arbitrary<any>
const runs = Number(process.env.RUNS ?? 1000)

for (const partBytes of [1, 250, 1_000_000]) test(`what is held of partitions and pages is what the actor had there, in parts of ${partBytes}`, async () => {
  const seen = { pages: 0, ahead: 0, meanwhile: 0, taken: 0, gaps: 0, fetched: 0, followed: 0, deep: 0 }
  await fc.assert(
    fc.asyncProperty(fc.array(step, { maxLength: 120, size: 'max' }), async (list) => {
      const actor = new DatabaseSync(':memory:')
      actor.exec(create())
      let now = 0
      let made = 0
      const core = new Core({
        sql: nodeSql(actor), manifest, now: () => now, newActorId: () => 'a1', partBytes, partTimeout: 100,
        pageSize: { both: 1, parts: 3, pages: 2 },
        // Every fourth row a device makes is for the first identity alone.
        check: ({ identity, before, after }) => (!before && identity === 'x' && (after!.a as number) % 4 === 0 ? { include: ['x'] } : undefined),
      })
      core.start()
      const at = new Map<number, Record<string, Held[]>>()
      const acts = (body: () => void) => {
        body()
        at.set(core.version, Object.fromEntries(names.map((t) => [t, actor.prepare(`select id, a, part, _mofu_arrival as arrival, _mofu_visibility is null as forAll from ${t} order by id`).all() as unknown as Held[]])))
      }
      acts(() => {})
      const phones = [new Phone('1', 'x'), new Phone('2', 'y')]
      for (const p of phones) await p.start(), await p.connect(core)
      const read = async (p: Phone) => {
        const what = await p.read()
        if (!what) return
        seen[what === 'page' ? 'pages' : 'taken']++
        if (what === 'page' && p.session.pages.length > 0) seen.ahead++
        const { cursor } = p
        for (const t of names) assert.deepEqual(p.confirmed(t), p.expected(t, at.get(cursor!)!), `${t} at ${cursor}`)
        if (p.ranges('both').some((x) => x.ranges.length > 1)) seen.gaps++
        if (p.confirmed('children').length > 0) seen.followed++
        if (p.confirmed('grandchildren').length > 0) seen.deep++
      }
      const serve = (p: Phone) => {
        const m = p.line && p.up.shift()
        if (!m) return
        const sent = JSON.parse(JSON.stringify(m))
        if (m.type === 'next') return core.next(p.line!)
        if (m.type === 'push') return acts(() => core.push(p.line!, sent))
        if (p.line!.place) seen.meanwhile++
        core.ask(p.line!, sent)
      }
      const of = (s: { table: string; part: string }) => ({ actor: 'workspace/w', table: s.table, partition: s.table === 'pages' ? null : s.part })
      for (const s of list) {
        now++
        const p = phones[s.d]!
        if (s.do === 'wait') {
          now += s.ms
          core.lapse()
          core.expire(now - 30)
        } else if (s.do === 'server') {
          acts(() => core.transaction(() => {
            for (const w of s.writes) {
              const there = actor.prepare(`select 1 from ${w.table} where id = ?`).get(w.id)
              if (w.what === 'insert' ? there : !there) continue
              const parent = followed(w.table)
              if (w.what === 'insert' && parent && !actor.prepare(`select 1 from ${parent} where id = ?`).get(w.part)) continue
              if (w.what === 'insert') core.insert(w.table, { id: w.id, a: w.a, part: w.part }, `s${made++}`, w.forAll ? {} : { include: ['x'] })
              else if (w.what === 'delete') core.delete(w.table, [w.id])
              // Deleted, and made again under its key where it was.
              else if (w.what === 'again') {
                const { part } = actor.prepare(`select part from ${w.table} where id = ?`).get(w.id) as { part: string }
                core.delete(w.table, [w.id])
                core.insert(w.table, { id: w.id, a: w.a, part }, `s${made++}`, w.forAll ? {} : { include: ['x'] })
              }
              else core.update(w.table, [w.id], { a: w.a })
            }
          }))
        } else if (s.do === 'app') {
          for (const w of s.writes) {
            const parent = followed(w.table)
            if (w.what === 'insert' && parent && !p.db.prepare(`select 1 from ${parent} where id = ?`).get(w.part)) continue
            if (w.what === 'insert') p.db.prepare(`insert into ${w.table} values (?, ?, ?, 'w') on conflict (id) do update set a = excluded.a`).run(w.id, w.a, w.part)
            else if (w.what === 'delete') p.db.prepare(`delete from ${w.table} where id = ?`).run(w.id)
            else p.db.prepare(`update ${w.table} set a = ? where id = ?`).run(w.a, w.id)
          }
        } else if (s.do === 'fetch') followed(s.table) || (await p.device.fetch('workspace/w', s.table, [[s.id], [`${s.id}${s.id}`]]))
        else if (['want', 'older', 'around'].includes(s.do)) {
          if (s.table === 'whole' || followed(s.table)) continue
          if (s.do !== 'older') await p.device.want(of(s))
          if (s.do !== 'want') await p.device.readOn(of(s), s.do === 'around' ? [{ before: s.at }, { after: s.at }] : undefined)
        }
        else if (s.do === 'unwant') ['both', 'parts'].includes(s.table) && (await p.device.unwant(of(s)))
        else if (s.do === 'say') await p.say()
        else if (s.do === 'serve') serve(p)
        else if (s.do === 'read') await read(p)
        else if (s.do === 'connect') await p.connect(core)
        else if (s.do === 'restart') await p.start(), await p.connect(core)
      }
      for (const p of phones) if (!p.line) await p.connect(core)
      // Until nobody has anything to say.
      for (let round = 0, quiet = false; !quiet; round++) {
        assert.ok(round < 500, 'it never ends')
        quiet = true
        for (const p of phones) {
          await p.say()
          while (p.up.length > 0) (quiet = false), serve(p)
          while (p.down.length > 0) (quiet = false), await read(p)
        }
      }
      for (const p of phones) {
        assert.equal(p.cursor, core.version)
        for (const t of ['mofu_outbox', 'mofu_asked']) assert.equal(p.db.prepare(`select count(*) as n from ${t}`).get()!.n, 0, t)
        assert.ok(p.ranges('pages').some((x) => x.wanted), 'a table that is not partitioned is wanted by every device')
        for (const t of ['both', 'parts', 'pages']) for (const x of p.ranges(t)) {
          const head = x.ranges.find(([, through]) => through === null)
          if (!x.wanted) seen.fetched++
          else assert.ok(head && (t !== 'parts' || head[0] === 0) && (t === 'parts' || x.places.length === 0), `what was wanted of ${t} is held`)
        }
        for (const t of names) assert.deepEqual(p.db.prepare(`select id, a, part from ${t} order by id`).all().map((r) => [r.id, r.a, r.part]), p.confirmed(t).map((r) => r.slice(0, 3)), 'the app sees what is confirmed')
      }
      assert.equal(actor.prepare('select count(*) as n from mofu_copies').get()!.n, 0, 'no copy is left')
    }),
    { numRuns: runs },
  )
  console.log(JSON.stringify(seen))
  for (const [what, n] of Object.entries(seen)) if (!['meanwhile', 'ahead'].includes(what) || partBytes < 1000) assert.ok(n > runs / 100, `${what}: ${n}`)
})

/** One device and the actor, and what is said between them until neither has more to say. */
const pair = async () => {
  const actor = new DatabaseSync(':memory:')
  actor.exec(create())
  let now = 0
  const core = new Core({ sql: nodeSql(actor), manifest, now: () => now, newActorId: () => 'a1', pageSize: { both: 2 } })
  core.start()
  for (const id of 'abcdef') core.insert('both', { id, a: 1, part: 'x' }, `g${id}`)
  const p = new Phone('1', 'x')
  await p.start()
  const settle = async () => {
    for (await p.say(); p.up.length + p.down.length > 0; await p.say()) {
      for (const m of p.up.splice(0)) m.type === 'ask' ? core.ask(p.line!, m) : m.type === 'push' ? core.push(p.line!, m) : core.next(p.line!)
      while (p.down.length > 0) await p.read()
    }
  }
  const shown = () => p.db.prepare('select id from both order by id').all().map((r) => r.id).join('')
  return { core, p, settle, shown, later: (t: number) => (now = t), x: { actor: 'workspace/w', table: 'both', partition: 'x' } }
}

test('a row the app has deleted leaves with its partition, and does not come back where the delete is not taken', async () => {
  const { core, p, settle, shown, x } = await pair()
  await p.connect(core)
  await p.device.want(x)
  await settle()
  p.db.exec(`delete from both where id = 'f'`)
  await p.device.unwant(x)
  assert.deepEqual([p.confirmed('both'), shown()], [[], ''])
  await settle()
  assert.deepEqual([shown(), p.db.prepare('select * from mofu_rows').all()], ['', []])
  // What was made there is sent, and is not seen once the actor has it.
  p.db.exec(`insert into both values ('g', 1, 'x', 'w')`)
  await settle()
  assert.equal(shown(), '')
  await p.device.want(x)
  await settle()
  assert.equal(shown(), 'eg')
})

test('after a full resync the newest page is held again, and of older ones what had not come', async () => {
  const { core, p, settle, shown, later, x } = await pair()
  await p.connect(core)
  await p.device.want(x)
  await settle()
  await p.device.readOn(x)
  await settle()
  assert.equal(shown(), 'cdef')
  await p.device.readOn(x)
  core.closed(p.line!)
  // It is away for longer than deletes are remembered.
  core.delete('both', ['d'])
  later(1000)
  core.expire(1000)
  await p.connect(core)
  await settle()
  assert.equal(shown(), 'abef')
  assert.deepEqual(p.ranges('both').map((r) => [r.places.length, r.ranges.length]), [[0, 2]])
  await p.device.readOn(x)
  await settle()
  assert.equal(shown(), 'abcef')
})

test('a row stays in its partition: the app cannot write another into its column', async () => {
  const { core, p, settle, x } = await pair()
  await p.connect(core)
  await p.device.want(x)
  await settle()
  assert.throws(() => p.db.exec(`update both set part = 'y'`), /partition/)
  p.db.exec(`update both set part = part, a = 2`)
  assert.equal(p.db.prepare('select count(*) as n from mofu_outbox').get()!.n, 2)
})

test('edits of a row in a partition that is not held are not refused as made on what another wrote, over several batches', async () => {
  const actor = new DatabaseSync(':memory:')
  actor.exec(create())
  const refuse = { a: ({ incoming, conflict }: { incoming: unknown; conflict: boolean }) => (conflict ? new Rejected('changed meanwhile') : incoming) as never }
  const core = new Core({ sql: nodeSql(actor), manifest, now: () => 0, newActorId: () => 'a1', resolutions: { both: refuse } })
  core.start()
  const p = new Phone('1', 'x')
  await p.start()
  await p.connect(core)
  const read = async () => { while (p.down.length > 0) await p.read() }
  const batches: [number, number, number][] = []
  const serve = () => {
    for (const m of p.up.splice(0)) {
      if (m.type === 'push') core.push(p.line!, m), batches.push([m.batch, m.ops.length, m.own!.length])
      else if (m.type === 'next') core.next(p.line!)
    }
  }
  await read()
  // The insert is on its way. Behind it wait two edits with more than a message holds between them.
  p.db.exec(`insert into both values ('r', 1, 'x', 'w')`)
  await p.say()
  p.db.exec(`update both set a = 2 where id = 'r'`)
  const fill = p.db.prepare(`insert into whole values (?, 1, 'x', 'w')`)
  for (let i = 0; i < 12; i++) fill.run(String(i).padEnd(100_000, '.'))
  p.db.exec(`update both set a = 3 where id = 'r'`)
  for (let i = 0; i < 9; i++) serve(), core.insert('whole', { id: `s${i}`, a: 1, part: 'x' }, `s${i}`), await read(), await p.say()
  assert.deepEqual(batches.map((b) => b[2]), [0, 1, 2, 3])
  assert.equal(actor.prepare(`select a from both where id = 'r'`).get()!.a, 3)
  assert.deepEqual([await p.device.outcomes(), p.confirmed('both')], [[], []])
  // Nothing waits, so nothing of them is kept.
  assert.equal(p.db.prepare('select own from mofu_actors').get()!.own, '[]')
})
