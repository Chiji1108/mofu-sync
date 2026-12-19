import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import type { Rec } from '@mofu-sync/server'
import { search } from '../../../examples/workspace/server/search.ts'
import { Tables } from '../src/tables.ts'

// The example's search across workspaces, asked of a projection as this package fills it, in the D1 that Miniflare runs: the
// query is the app's, and whether it says what a person may read is seen here.

const text = (name: string) => ({ name, type: 'text' as const, nullable: false, representation: 'value' as const })
// The two tables the example tells downstream, by the names its definition gives them.
const manifest = {
  actor: 'workspace',
  tables: [
    { name: 'members', key: ['userId'], paged: false, columns: [text('userId'), text('role')] },
    { name: 'messages', key: ['id'], paged: false, columns: [text('id'), text('channelId'), text('author'), text('body')] },
  ],
}

test('a search across workspaces finds what a person may read: of a workspace they are in, not hidden from them, and not for others only', async (t) => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch: () => new Response(null) }', compatibilityDate: '2026-12-01', d1Databases: ['SEARCH'] }))
  t.after(() => mf.dispose())
  const db = (await mf.getD1Database('SEARCH')) as unknown as D1Database
  const tables = new Tables(manifest)
  await tables.setUp(db)
  let version = 0
  const row = (actor: string, table: string, key: string, values: Record<string, string>, visibility: null | { exclude: string[] } | { include: string[] } = null): Rec =>
    ({ format: 1, actor, pass: 1, version: ++version, kind: 'row', table, key: [key], values, visibility, follows: [] })
  const member = (actor: string, userId: string) => row(actor, 'members', userId, { userId, role: 'member' })
  const message = (actor: string, id: string, body: string, visibility?: { exclude: string[] } | { include: string[] }) => row(actor, 'messages', id, { id, channelId: 'general', author: 'bob', body }, visibility ?? null)
  const said = [
    member('one', 'alice'), member('one', 'bob'), member('two', 'bob'),
    message('one', 'm1', 'The paint is here'),
    message('one', 'm2', 'Paint, but not for Alice', { exclude: ['alice'] }),
    message('one', 'm3', 'Paint for Bob alone', { include: ['bob'] }),
    message('one', 'm4', 'Nothing of it'),
    message('two', 'm5', 'Paint in a workspace Alice is not in'),
  ]
  await db.batch(said.flatMap((r) => tables.statements(db, r, 0)))
  const found = async (who: string) => (await search(db, who, 'PAINT')).map((f) => `${f.workspace} ${f.channelId} ${f.id}`).sort()
  assert.deepEqual(await found('alice'), ['one general m1'])
  assert.deepEqual(await found('bob'), ['one general m1', 'one general m2', 'one general m3', 'two general m5'])
  assert.deepEqual(await found('mallory'), [])
  // Alice leaves the first workspace: the projection is told, and she finds nothing more.
  await db.batch(tables.statements(db, { format: 1, actor: 'one', pass: 1, version: ++version, kind: 'gone', table: 'members', key: ['alice'] }, 0))
  assert.deepEqual(await found('alice'), [])
})
