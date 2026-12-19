import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { Core, type Rec } from '@mofu-sync/server'
import { nodeSql } from '../../server/test/node.ts'
import { Tables } from '../src/tables.ts'
import { d1 } from './d1.ts'

// A projection beside actors: the server's core tells of random histories, the records are read in any order, twice, and some
// together, and once everything was read the projection holds what each actor says it holds.

const column = (name: string, type: 'text' | 'blob' = 'text', nullable = false) => ({ name, type, nullable, representation: 'value' as const })
const manifest = {
  actor: 'workspace',
  tables: [
    { name: 'lists', key: ['id'], paged: false, columns: [column('id'), column('title'), column('icon', 'text', true)] },
    { name: 'tasks', key: ['id'], paged: false, columns: [column('id'), column('list'), column('title')], parent: { table: 'lists', by: ['list'] } },
    { name: 'steps', key: ['task', 'n'], paged: false, columns: [column('task'), column('n'), column('title')], parent: { table: 'tasks', by: ['task'] } },
  ],
}
const actor = (name: string, tables: Record<string, true | { without: string[] }> = { lists: true, tasks: true, steps: true }) => {
  const db = new DatabaseSync(':memory:')
  db.exec(`create table lists (id text primary key not null, title text not null, icon text); create table tasks (id text primary key not null, list text not null, title text not null);
    create table steps (task text not null, n text not null, title text not null, primary key (task, n))`)
  const core = new Core({ sql: nodeSql(db), manifest, newActorId: () => name, now: () => 0, downstream: { actor: name, tables, recordBytes: 400 } })
  core.start()
  return core
}
/** Everything not yet told, each call stored. */
const tell = (core: Core, most?: number) => {
  const out: Rec[] = []
  while (core.untold) {
    const next = core.tellNext(most)!
    out.push(...next.records)
    core.tellStored(next.told)
  }
  return out
}
const projected = async (db: D1Database, of: string) => {
  const out: unknown[] = []
  for (const { name, key, columns } of manifest.tables) {
    const { results } = await db.prepare(`select * from ${name} where actor = ?1 order by ${key.join(', ')}`).bind(of).all<Record<string, unknown>>()
    for (const r of results) out.push([name, key.map((k) => r[k]), Object.fromEntries(columns.map((c) => [c.name, r[c.name] instanceof Uint8Array ? Buffer.from(r[c.name] as Uint8Array).toString('base64') : r[c.name]])), r.version, r.hiddenFrom, r.visibleTo])
  }
  return out
}
/** What an actor says it holds: the rows of one more pass. */
const said = (core: Core) => {
  core.republish()
  const rows = tell(core).filter((r) => r.kind === 'row')
  const order = manifest.tables.map((t) => t.name)
  return rows
    .sort((x, y) => order.indexOf(x.table) - order.indexOf(y.table) || (JSON.stringify(x.key) < JSON.stringify(y.key) ? -1 : 1))
    .map((r) => [r.table, r.key, { ...Object.fromEntries(manifest.tables.find((t) => t.name === r.table)!.columns.map((c) => [c.name, null])), ...r.values }, r.version,
      JSON.stringify(r.visibility && 'exclude' in r.visibility ? r.visibility.exclude : []), r.visibility && 'include' in r.visibility ? JSON.stringify(r.visibility.include) : null])
}

test('a row is kept as it was told, with its actor, its version and whom it is for; a blob as bytes, and a column left out as null', async () => {
  const { d1: db } = d1()
  const tables = new Tables(manifest)
  await tables.setUp(db)
  await tables.setUp(db)
  const core = actor('a', { lists: { without: ['title'] }, tasks: true, steps: true })
  core.insert('lists', { id: 'l', title: 'Home', icon: 'AAEC' }, 'g1', { exclude: ['mallory'] })
  core.insert('tasks', { id: 't', list: 'l', title: 'Paint' }, 'g2')
  core.insert('lists', { id: 'k', title: 'Work', icon: null }, 'g3', { include: ['alice'] })
  await db.batch(tell(core).flatMap((r) => tables.statements(db, r, 0)))
  assert.deepEqual(await projected(db, 'a'), [
    ['lists', ['k'], { id: 'k', title: null, icon: null }, 3, '[]', '["alice"]'],
    ['lists', ['l'], { id: 'l', title: null, icon: 'AAEC' }, 1, '["mallory"]', null],
    ['tasks', ['t'], { id: 't', list: 'l', title: 'Paint' }, 2, '["mallory"]', null],
  ])
  assert.deepEqual(await projected(db, 'b'), [])

  // A document is bytes in the actor, base64 in a record, and bytes again here.
  const files = new Tables({ actor: 'workspace', tables: [{ name: 'files', key: ['id'], paged: false, columns: [column('id'), column('data', 'blob', true)] }] })
  await files.setUp(db)
  await db.batch(files.statements(db, { format: 1, actor: 'a', pass: 1, version: 9, kind: 'row', table: 'files', key: ['f'], values: { id: 'f', data: 'AAEC/w==' }, visibility: null, follows: [] }, 0))
  const { data } = (await db.prepare('select data from files').first<{ data: ArrayBuffer | Uint8Array }>())!
  assert.deepEqual([...new Uint8Array(data)], [0, 1, 2, 255])
})

test('a table of more columns than one statement of D1 takes values for is refused as the projection is made', () => {
  const wide = (columns: number) => ({ actor: 'workspace', tables: [{ name: 'wide', key: ['id'], paged: false, columns: Array.from({ length: columns }, (_, i) => column(i ? `c${i}` : 'id')) }] })
  new Tables(wide(92))
  assert.throws(() => new Tables(wide(93)), /"wide" has 93 columns, and may have 92/)
})

test('a gone takes what follows the row with it, however far down, and a row that comes after its gone or the gone of one it follows is not kept', async () => {
  const { d1: db, db: under } = d1()
  const tables = new Tables(manifest)
  await tables.setUp(db)
  const core = actor('a')
  core.insert('lists', { id: 'l', title: 'Home', icon: null }, 'g1')
  core.insert('tasks', { id: 't', list: 'l', title: 'Paint' }, 'g2')
  core.insert('steps', { task: 't', n: '1', title: 'Buy paint' }, 'g3')
  core.insert('lists', { id: 'k', title: 'Work', icon: null }, 'g4')
  core.insert('tasks', { id: 'u', list: 'k', title: 'Write' }, 'g5')
  const before = tell(core)
  core.delete('lists', ['l'])
  const gone = tell(core)
  assert.deepEqual(gone.map((r) => r.kind), ['gone'])
  const apply = (records: Rec[]) => db.batch(records.flatMap((r) => tables.statements(db, r, 0)))
  await apply(before)
  assert.equal((await projected(db, 'a')).length, 5)
  await apply(gone)
  const left = [['lists', ['k'], { id: 'k', title: 'Work', icon: null }, 4, '[]', null], ['tasks', ['u'], { id: 'u', list: 'k', title: 'Write' }, 5, '[]', null]]
  assert.deepEqual(await projected(db, 'a'), left)
  // Nothing is left of which rows followed which, but of those that are held.
  assert.deepEqual(under.prepare('select tab, key, of_tab, of_key from mofu_follows').all().map((r) => ({ ...r })), [{ tab: 'tasks', key: '["u"]', of_tab: 'lists', of_key: '["k"]' }])
  // The same again, late: the step is not kept, though its own task is not said to be gone.
  await apply(before)
  assert.deepEqual(await projected(db, 'a'), left)
})

const random = (seed: number) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32)

const history = async (seed: number, db: D1Database) => {
    const rnd = random(seed)
    const pick = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)]!
    const tables = new Tables(manifest)
    await tables.setUp(db)
    const cores = [actor('a'), actor('b')]
    const waiting: Rec[] = []
    let n = 0
    const read = async (all = false) => {
      while (waiting.length > 0) {
        const batch: Rec[] = []
        for (let i = 1 + Math.floor(rnd() * 6); i > 0 && waiting.length > 0; i--) {
          const at = Math.floor(rnd() * waiting.length)
          // Given again later, some of the time.
          batch.push(rnd() < 0.25 ? waiting[at]! : waiting.splice(at, 1)[0]!)
        }
        await db.batch(batch.flatMap((r) => tables.statements(db, r, 0)))
        if (!all && rnd() < 0.5) return
      }
    }
    for (let step = 0; step < 120; step++) {
      const core = pick(cores)
      const what = rnd()
      const id = (kind: string) => `${kind}${Math.floor(rnd() * 5)}`
      const title = () => 'x'.repeat(rnd() < 0.1 ? 500 : 1 + Math.floor(rnd() * 5))
      const visibility = () => (rnd() < 0.2 ? { exclude: ['mallory'] } : rnd() < 0.1 ? { include: ['alice'] } : undefined)
      try {
        if (what < 0.15) core.insert('lists', { id: id('l'), title: title(), icon: rnd() < 0.3 ? 'AAEC' : null }, `g${n++}`, visibility())
        else if (what < 0.3) core.insert('tasks', { id: id('t'), list: id('l'), title: title() }, `g${n++}`)
        else if (what < 0.45) core.insert('steps', { task: id('t'), n: id('n'), title: title() }, `g${n++}`)
        else if (what < 0.55) core.update('lists', [id('l')], { title: title() })
        else if (what < 0.65) core.update('tasks', [id('t')], { title: title() })
        else if (what < 0.72) core.delete('lists', [id('l')])
        else if (what < 0.8) core.delete('tasks', [id('t')])
        else if (what < 0.85) core.delete('steps', [id('t'), id('n')])
        else if (what < 0.88) core.republish()
      } catch {
        // A row that is there already, or is not, or follows none: no write.
      }
      if (rnd() < 0.4 && core.untold) {
        const next = core.tellNext(1 + Math.floor(rnd() * 4))!
        waiting.push(...next.records)
        // Stored, and sometimes not known to be: the same is told again.
        if (rnd() < 0.8) core.tellStored(next.told)
      }
      if (rnd() < 0.3) await read()
    }
    // The second actor ends, some of the time.
    const ended = rnd() < 0.3
    for (const core of cores) waiting.push(...tell(core))
    if (ended) waiting.push(cores[1]!.ending!)
    const truth = [said(cores[0]!), ended ? [] : said(cores[1]!)]
    await read(true)
    assert.deepEqual([await projected(db, 'a'), await projected(db, 'b')], truth)
}

for (let seed = 1; seed <= Number(process.env.RUNS ?? 40); seed++) {
  test(`random histories of two actors, read in any order, twice and by halves: ${seed}`, () => history(seed, d1().d1))
}

test('the same, with the D1 that Miniflare runs', async (t) => {
  for (const seed of [1, 2, 3]) {
    const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch: () => new Response(null) }', compatibilityDate: '2026-12-01', d1Databases: ['SEARCH'] }))
    t.after(() => mf.dispose())
    await history(seed, (await mf.getD1Database('SEARCH')) as unknown as D1Database)
  }
})
