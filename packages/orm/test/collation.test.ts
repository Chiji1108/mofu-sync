import assert from 'node:assert/strict'
import { test } from 'node:test'
import { notes as testServer } from '../../../native/test/host.ts'
import { comments, notes, notebook, queries, schema, tables } from '../../../examples/notes/generated/mofu.ts'
import { openDatabase } from '../src/index.ts'

// Imported applications can have a non-BINARY default on an actor, key or
// ordinary value column. Their sync identities must still match byte for byte.
const legacy = {
  ...schema,
  migrations: schema.migrations.map(step => ({
    ...step,
    statements: step.statements.map(sql => sql.replaceAll('"notebook" TEXT', '"notebook" TEXT COLLATE NOCASE')
      .replace('"note" TEXT NOT NULL', '"note" TEXT COLLATE NOCASE NOT NULL')
      .replace('id TEXT PRIMARY KEY', 'id TEXT COLLATE NOCASE PRIMARY KEY')
      .replace('title TEXT NOT NULL', 'title TEXT COLLATE NOCASE NOT NULL')),
  })),
}

test('an imported NOCASE actor never aliases a second scope, including upserts, snapshots and deltas', async t => {
  const host = await testServer()
  t.after(() => host.close())
  const config = {
    file: ':memory:',
    server: host.server,
    identity: 'demo',
    token: async () => 'local-test',
    realtime: false,
    pollInterval: false,
  } as const
  await using device = await openDatabase(legacy, tables, config)
  await using peer = await openDatabase(legacy, tables, config)
  const a = device.scope(notebook, 'home')
  const b = device.scope(notebook, 'HOME')
  const reader = peer.scope(notebook, 'home')
  const other = peer.scope(notebook, 'HOME')
  const signal = AbortSignal.timeout(10_000)
  await a.insert(notes, { id: 'a', title: 'Tea' })
  await b.insert(notes, { id: 'b', title: 'Milk' })
  assert.equal(await a.from(notes).count(), 1)
  assert.equal(await a.find(notes, 'b'), undefined)
  assert.equal(await a.find(notes, 'A'), undefined)
  assert.equal((await a.from(notes).where({ title: 'tea' }).first())?.title, 'Tea')
  assert.deepEqual(await queries.byTitle(a, { term: null }).all(), [{ id: 'a', title: 'Tea', rating: null }])
  await assert.rejects(device.sql("UPDATE notes SET notebook='HOME' WHERE id='a'"), /cannot change/)
  await assert.rejects(device.sql("UPDATE notes SET id='A' WHERE id='a'"), /cannot change/)
  await assert.rejects(a.upsert(notes, { id: 'A', title: 'Other' }), /BINARY/)
  await assert.rejects(b.upsert(notes, { id: 'a', title: 'Other' }), /different actor/)
  assert.equal((await a.find(notes, 'a'))!.title, 'Tea')
  await a.sync({ signal })
  await b.sync({ signal })
  await reader.sync({ signal })
  await other.sync({ signal })
  assert.equal((await reader.find(notes, 'a'))!.title, 'Tea')
  assert.equal((await other.find(notes, 'b'))!.title, 'Milk')
  await a.byKey(notes, 'a').update({ title: 'TEA' })
  await a.sync({ signal })
  await reader.sync({ signal })
  assert.equal((await reader.find(notes, 'a'))!.title, 'TEA')
  await a.byKey(notes, 'a').delete()
  await a.sync({ signal })
  await reader.sync({ signal })
  assert.equal(await reader.from(notes).count(), 0)
  assert.equal((await other.find(notes, 'b'))!.title, 'Milk')
})

test('page membership compares partition identifiers byte for byte on a legacy table', async () => {
  await using db = await openDatabase(legacy, tables, { file: ':memory:' })
  const home = db.scope(notebook, 'home')
  await home.insertMany(comments, [
    { id: 'a', note: 'Room', body: 'Upper' },
    { id: 'b', note: 'room', body: 'Lower' },
  ])
  assert.equal(await home.from(comments).where({ note: 'room' }).count(), 2)
  const page = await home.page(comments, { size: 5, partition: 'room' }).get()
  assert.deepEqual(page.rows.map(c => c.body), ['Lower'])
  assert.equal((await home.page(comments, { size: 1, partition: 'Room' }).get()).hasMoreLocal, false)
})

// A legacy constraint can ask SQLite to delete a conflicting row. That
// policy must not capture another notebook's or an unassigned row.
const conflictSchema = (policy: 'REPLACE' | 'IGNORE') => ({
  ...schema,
  migrations: schema.migrations.map(step => ({
    ...step,
    statements: step.statements.map(sql => sql
      .replace('id TEXT PRIMARY KEY NOT NULL', `id TEXT PRIMARY KEY ON CONFLICT ${policy} NOT NULL`)
      .replace('title TEXT NOT NULL', `title TEXT NOT NULL UNIQUE ON CONFLICT ${policy}`)),
  })),
})
const replaceOnConflict = conflictSchema('REPLACE')

for (const policy of ['REPLACE', 'IGNORE'] as const) {
  test(`imported ${policy} policies cannot mask an actor conflict on ORM writes`, async () => {
    await using db = await openDatabase(conflictSchema(policy), tables, { file: ':memory:' })
    const home = db.scope(notebook, 'home')
    const away = db.scope(notebook, 'away')
    await away.insert(notes, { id: 'a', title: 'Tea', draft: 'keep' })
    await db.insert(notes, { id: 'b', title: 'Milk', draft: 'secret' })
    await home.insert(notes, { id: 'c', title: 'Coffee' })
    await assert.rejects(home.insert(notes, { id: 'a', title: 'Other' }), /UNIQUE/)
    await assert.rejects(home.upsert(notes, { id: 'd', title: 'Tea' }), /UNIQUE/)
    await assert.rejects(home.byKey(notes, 'c').update({ title: 'Milk' }), /UNIQUE/)
    await assert.rejects(home.insertMany(notes, [{ id: 'e', title: 'Water' }, { id: 'f', title: 'Tea' }]), /UNIQUE/)
    assert.equal(await home.insert(notes, { id: 'a', title: 'Coffee' }, { onConflict: 'ignore' }), undefined)
    assert.equal((await away.find(notes, 'a'))?.draft, 'keep')
    assert.equal((await db.find(notes, 'b'))?.draft, 'secret')
    assert.deepEqual((await home.from(notes).all()).map(row => row.title), ['Coffee'])
  })
}

test('a conflicting remote snapshot or delta rolls back including the cursor and can be retried after repair', async t => {
  const host = await testServer()
  t.after(() => host.close())
  const config = {
    file: ':memory:', server: host.server, identity: 'demo',
    token: async () => 'local-test', realtime: false, pollInterval: false,
  } as const
  await using peer = await openDatabase(schema, tables, config)
  await using db = await openDatabase(replaceOnConflict, tables, config)
  const remote = peer.scope(notebook, 'home')
  const home = db.scope(notebook, 'home')
  const signal = AbortSignal.timeout(10_000)
  await db.insert(notes, { id: 'private', title: 'Tea', draft: 'keep' })
  await remote.insert(notes, { id: 'a', title: 'Tea' })
  await remote.sync({ signal })
  await assert.rejects(home.sync({ signal }), { reason: 'localConflict', message: /SQLite rejected/ })
  assert.equal((await db.find(notes, 'private'))?.draft, 'keep')
  assert.equal(await home.find(notes, 'a'), undefined)
  await db.byKey(notes, 'private').update({ title: 'Original' })
  await home.sync({ signal })
  assert.equal((await home.find(notes, 'a'))?.title, 'Tea')
  await remote.byKey(notes, 'a').update({ title: 'Original' })
  await remote.sync({ signal })
  await assert.rejects(home.sync({ signal }), { reason: 'localConflict', message: /SQLite rejected/ })
  assert.equal((await db.find(notes, 'private'))?.draft, 'keep')
  assert.equal((await home.find(notes, 'a'))?.title, 'Tea')
  await db.byKey(notes, 'private').update({ title: 'Coffee' })
  await home.sync({ signal })
  assert.equal((await home.find(notes, 'a'))?.title, 'Original')
  assert.equal((await db.find(notes, 'private'))?.draft, 'keep')
})

test('a realtime connection pauses on a local constraint until the application retries', async t => {
  const host = await testServer()
  t.after(() => host.close())
  const config = {
    file: ':memory:', server: host.server, identity: 'demo',
    token: async () => 'local-test', pollInterval: false,
  } as const
  await using peer = await openDatabase(schema, tables, config)
  await using db = await openDatabase(replaceOnConflict, tables, { ...config, realtime: true })
  const signal = AbortSignal.timeout(10_000)
  const remote = peer.scope(notebook, 'home')
  const home = db.scope(notebook, 'home')
  await db.insert(notes, { id: 'private', title: 'Tea' })
  await remote.insert(notes, { id: 'a', title: 'Tea' })
  await remote.sync({ signal })
  const release = home.hold()
  try {
    await assert.rejects(home.sync({ signal }), { reason: 'localConflict' })
    assert.equal(home.actor.connection.current, 'localConflict')
    assert.equal((await db.find(notes, 'private'))?.title, 'Tea')
    await db.byKey(notes, 'private').update({ title: 'Coffee' })
    await home.sync({ signal })
    assert.equal((await home.find(notes, 'a'))?.title, 'Tea')
  } finally {
    release()
  }
})
