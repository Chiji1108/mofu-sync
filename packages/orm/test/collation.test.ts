import assert from 'node:assert/strict'
import { test } from 'node:test'
import { notes as testServer } from '../../../native/test/host.ts'
import { notes, notebook, queries, schema, tables } from '../../../examples/notes/generated/mofu.ts'
import { openDatabase } from '../src/index.ts'

// Imported applications can have a non-BINARY default on an actor, key or
// ordinary value column. Their sync identities must still match byte for byte.
const legacy = {
  ...schema,
  migrations: schema.migrations.map(step => ({
    ...step,
    statements: step.statements.map(sql => sql.replaceAll('"notebook" TEXT', '"notebook" TEXT COLLATE NOCASE')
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
