import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { Core, content, type Rec } from '@mofu-sync/server'
import { nodeSql } from '../../server/test/node.ts'
import { read, type Options } from '../src/index.ts'
import { Tables } from '../src/tables.ts'
import { d1 } from './d1.ts'
import { K2 } from './k2.ts'

// A reader between a stream and a database: actors of the server's core tell something that stands for K2, and what is read
// from it is in tables. With Node's SQLite for D1, and once with the D1 that Miniflare runs.

const text = (name: string) => ({ name, type: 'text' as const, nullable: false, representation: 'value' as const })
const manifest = {
  actor: 'workspace',
  tables: [
    { name: 'lists', key: ['id'], paged: false, columns: [text('id'), text('title')] },
    { name: 'tasks', key: ['id'], paged: false, columns: [text('id'), text('list'), text('title')], parent: { table: 'lists', by: ['list'] } },
  ],
}
const world = (t: TestContext, to = d1().d1) => {
  const k2 = new K2()
  t.mock.method(globalThis, 'fetch', k2.fetch)
  const cores = new Map<string, Core>()
  const actor = (name: string) => {
    const db = new DatabaseSync(':memory:')
    db.exec('create table lists (id text primary key not null, title text not null); create table tasks (id text primary key not null, list text not null, title text not null)')
    const core = new Core({ sql: nodeSql(db), manifest, newActorId: () => name, now: () => 0, downstream: { actor: name, tables: { lists: true, tasks: true } } })
    core.start()
    cores.set(name, core)
    return core
  }
  /** What the actors' alarms do: everything not yet told is in the stream. */
  const alarms = () => {
    for (const core of cores.values()) {
      while (core.untold) {
        const next = core.tellNext()!
        k2.produce(...next.contents)
        core.tellStored(next.told)
      }
    }
  }
  const asked: string[] = []
  const options: Options = {
    from: { endpoint: 'https://stream.k2.test', token: 'token' },
    to,
    definition: { manifest },
    actors: { namespace: { getByName: (name) => ({ republish: () => (asked.push(name), cores.get(name)?.republish()) }) }, ids: async () => [...cores.keys()] },
  }
  const rows = async () => (await to.prepare('select actor, id, title, version from lists union all select actor, id, title, version from tasks order by actor, id').all<{ actor: string; id: string; title: string; version: number }>()).results.map((r) => `${r.actor} ${r.id} ${r.title} @${r.version}`)
  return { k2, actor, alarms, asked, options, rows, to, ended: (name: string) => cores.delete(name) }
}

test('a new projection asks every actor for everything, after it has its place in the stream, and keeps what they tell; the next run asks no one', async (t) => {
  const w = world(t)
  const a = w.actor('a')
  a.insert('lists', { id: 'l', title: 'Home' }, 'g1')
  a.insert('tasks', { id: 't', list: 'l', title: 'Paint' }, 'g2')
  w.alarms()
  w.actor('b').insert('lists', { id: 'l', title: 'Work' }, 'g1')
  assert.deepEqual(await read(w.options), { records: 3 })
  assert.deepEqual([w.asked, w.k2.asked[0]], [['a', 'b'], '/subscriptions'])
  w.alarms()
  await read(w.options)
  assert.deepEqual(await w.rows(), ['a l Home @1', 'a t Paint @2', 'b l Work @1'])
  a.delete('lists', ['l'])
  w.alarms()
  await read(w.options)
  assert.deepEqual([await w.rows(), w.asked], [['b l Work @1'], ['a', 'b']])
})

test('what was written and not said to be read is read again and comes to the same; what could not be written is let go and given again', async (t) => {
  const w = world(t)
  const a = w.actor('a')
  await read(w.options)
  a.insert('lists', { id: 'l', title: 'Home' }, 'g1')
  w.alarms()
  await read(w.options)
  a.update('lists', ['l'], { title: 'House' })
  w.alarms()
  w.k2.failing.push({ path: /ack$/, code: 10211 })
  await assert.rejects(read(w.options), /10211/)
  assert.deepEqual(await w.rows(), ['a l House @2'])
  w.k2.expire()
  assert.ok((await read(w.options)).records > 0)
  assert.deepEqual(await w.rows(), ['a l House @2'])

  a.update('lists', ['l'], { title: 'Home again' })
  w.alarms()
  const { batch } = w.to
  t.mock.method(w.to, 'batch', (statements: D1PreparedStatement[]) => (statements.some((s) => JSON.stringify(s).includes('Home again')) ? Promise.reject(new Error('D1 is away')) : batch.call(w.to, statements)))
  await assert.rejects(read(w.options), /D1 is away/)
  assert.equal(w.k2.asked.at(-1)?.split('/').at(-1), 'nack')
  t.mock.restoreAll()
  t.mock.method(globalThis, 'fetch', w.k2.fetch)
  await read(w.options)
  assert.deepEqual(await w.rows(), ['a l Home again @3'])
})

test('a reader that was away for longer than the stream keeps records asks every actor again, some in each run', async (t) => {
  const w = world(t)
  for (let i = 0; i < 120; i++) w.actor(`w${String(i).padStart(3, '0')}`).insert('lists', { id: 'l', title: `${i}` }, 'g1')
  const runs = []
  for (let i = 0; i < 4; i++) {
    await read(w.options)
    runs.push(w.asked.length)
    w.alarms()
  }
  assert.deepEqual(runs, [50, 100, 120, 120])
  await read(w.options)
  assert.equal((await w.rows()).length, 120)
  // Eight days later.
  await w.to.prepare('update mofu_reader set read_at = read_at - 8 * 86400000').run()
  await read(w.options)
  assert.equal(w.asked.length, 170)
})

test('a record that is no actor\'s is passed over, and one in a format of a newer actor stops the reader where it is', async (t) => {
  const w = world(t)
  const a = w.actor('a')
  a.insert('lists', { id: 'l', title: 'Home' }, 'g1')
  await read(w.options)
  w.k2.produce('not JSON', JSON.stringify({ hello: 1 }))
  w.alarms()
  await read(w.options)
  assert.deepEqual(await w.rows(), ['a l Home @1'])
  w.k2.produce(JSON.stringify({ format: 2, actor: 'a', pass: 9, version: 9, kind: 'all' }))
  await assert.rejects(read(w.options), /format 2/)
  assert.deepEqual([await w.rows(), w.k2.asked.at(-1)?.endsWith('/consume')], [['a l Home @1'], true])
})

test('a run is few queries as D1 counts them, however much it reads: what one read gave is one batch', async (t) => {
  const db = d1()
  const w = world(t, db.d1)
  const a = w.actor('a')
  await read(w.options)
  a.insert('lists', { id: 'l', title: 'Home' }, 'g')
  for (let i = 0; i < 700; i++) a.insert('tasks', { id: `t${i}`, list: 'l', title: 'x' }, `g${i}`)
  w.alarms()
  const before = db.queries()
  assert.deepEqual(await read(w.options), { records: 702 })
  assert.ok(db.queries() - before < 20, `${db.queries() - before} queries`)
  assert.equal((await w.rows()).length, 701)
})

test('a reader that was away for longer than the stream keeps records deletes what it holds of actors the app no longer has: they ended, and it was not there to read so', async (t) => {
  const w = world(t)
  const [a, b] = [w.actor('a'), w.actor('b')]
  a.insert('lists', { id: 'l', title: 'Home' }, 'g1')
  b.insert('lists', { id: 'l', title: 'Work' }, 'g1')
  b.insert('tasks', { id: 't', list: 'l', title: 'Write' }, 'g2')
  b.delete('tasks', ['t'])
  b.insert('tasks', { id: 'u', list: 'l', title: 'Read' }, 'g3')
  await read(w.options)
  w.alarms()
  await read(w.options)
  assert.deepEqual(await w.rows(), ['a l Home @1', 'b l Work @1', 'b u Read @4'])
  // The second workspace ends, and what it told of that is in the stream for seven days. The reader comes back after eight.
  w.ended('b')
  const left = async () => Object.fromEntries(await Promise.all(['mofu_gone', 'mofu_whole', 'mofu_follows'].map(async (t) => [t, (await w.to.prepare(`select count(*) as n from ${t} where actor = 'b'`).first<{ n: number }>())!.n])))
  assert.deepEqual(await left(), { mofu_gone: 1, mofu_whole: 1, mofu_follows: 1 })
  // Away for six days, it deletes nothing: the record that says so is still to come.
  await w.to.prepare('update mofu_reader set read_at = read_at - 6 * 86400000').run()
  await read(w.options)
  assert.equal((await w.rows()).length, 3)
  await w.to.prepare('update mofu_reader set read_at = read_at - 8 * 86400000').run()
  await read(w.options)
  assert.deepEqual([await w.rows(), await left(), w.asked.slice(-1)], [['a l Home @1'], { mofu_gone: 0, mofu_whole: 0, mofu_follows: 0 }, ['a']])
  w.alarms()
  await read(w.options)
  assert.deepEqual(await w.rows(), ['a l Home @1'])
})

test('with the D1 that Miniflare runs: tables are made, rows are kept with their bytes, and a gone takes what follows it', async (t) => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch: () => new Response(null) }', compatibilityDate: '2026-12-01', d1Databases: ['SEARCH'] }))
  t.after(() => mf.dispose())
  const to = (await mf.getD1Database('SEARCH')) as unknown as D1Database
  const w = world(t, to)
  const a = w.actor('a')
  a.insert('lists', { id: 'l', title: 'Home' }, 'g1', { exclude: ['mallory'] })
  a.insert('tasks', { id: 't', list: 'l', title: 'Paint' }, 'g2')
  a.insert('lists', { id: 'k', title: 'Work' }, 'g3')
  await read(w.options)
  w.alarms()
  await read(w.options)
  await read(w.options)
  assert.deepEqual(await w.rows(), ['a k Work @3', 'a l Home @1', 'a t Paint @2'])
  assert.deepEqual(await to.prepare('select hiddenFrom, visibleTo, pass from tasks').first(), { hiddenFrom: '["mallory"]', visibleTo: null, pass: 2 })
  a.delete('lists', ['l'])
  w.alarms()
  await read(w.options)
  assert.deepEqual(await w.rows(), ['a k Work @3'])

  const files = new Tables({ actor: 'workspace', tables: [{ name: 'files', key: ['id', 'n'], paged: false, columns: [text('id'), { ...text('n'), type: 'integer' }, { ...text('data'), type: 'blob', nullable: true }] }] })
  await files.setUp(to)
  const file: Rec = { format: 1, actor: 'a', pass: 1, version: 9, kind: 'row', table: 'files', key: ['f', 1], values: { id: 'f', n: 1, data: 'AAEC/w==' }, visibility: { include: ['alice'] }, follows: [] }
  assert.ok(content(file).length > 0)
  await to.batch(files.statements(to, file, 0))
  const kept = (await to.prepare('select id, n, data, visibleTo from files').first<{ id: string; n: number; data: ArrayBuffer | number[]; visibleTo: string }>())!
  assert.deepEqual([kept.id, kept.n, [...new Uint8Array(kept.data as ArrayBuffer)], kept.visibleTo], ['f', 1, [0, 1, 2, 255], '["alice"]'])
})
