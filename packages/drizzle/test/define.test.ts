import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blob, getTableConfig, integer, numeric, primaryKey, QueryBuilder, real, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { digest } from '@mofu-sync/definition'
import { attachment, counter, define, type Reference, map, reject, Rejected, resolve, set, synced } from '../src/index.ts'

// Each test makes the tables it speaks of: what is said of one is kept on it.
const messages = () => sqliteTable('messages', { id: text().primaryKey(), channelId: text().notNull(), body: text().notNull() })
const reactions = () => sqliteTable(
  'reactions',
  { messageId: text().notNull(), userId: text().notNull(), emoji: text().notNull() },
  (t) => [primaryKey({ columns: [t.messageId, t.userId, t.emoji] })],
)
const tasks = () => sqliteTable('tasks', {
  id: text().primaryKey(),
  title: text().notNull(),
  assignee: text(),
  notes: blob({ mode: 'buffer' }),
  done: integer({ mode: 'boolean' }).notNull().default(false),
  votes: integer().notNull().default(0),
  weight: real(),
  progress: real().notNull().default(0),
  tags: text({ mode: 'json' }).$type<string[]>().notNull().default([]),
  fields: text({ mode: 'json' }).$type<Record<string, string>>().notNull().default({}),
})
const local = sqliteTable('local_only', { id: text().primaryKey() })

const doc = { representation: 'payload' as const, format: 'doc', merge: (a: Uint8Array) => a }

test('a definition is read from the tables: names, keys, types, and the strategies that were said', () => {
  const said = {
    tasks: synced(tasks(), {
      columnStrategies: {
        assignee: resolve.rejectConflict(),
        done: resolve(({ current, incoming, conflict }) => (conflict ? current || incoming : incoming)),
        notes: doc,
        votes: counter(),
        progress: resolve.max(),
        tags: set(),
        fields: map(),
      },
    }),
    messages: synced(messages(), (t) => ({ partitionBy: t.channelId, paged: true })),
  }
  const schema = { ...said, reactions: synced(reactions(), (t) => ({ parent: { table: said.messages, by: t.messageId } })), local }
  const d = define('workspace', { ...schema, roles: ['owner'], helper: () => {} })
  assert.deepEqual(d.manifest, {
    actor: 'workspace',
    tables: [
      {
        name: 'tasks',
        key: ['id'],
        columns: [
          { name: 'id', type: 'text', nullable: false, representation: 'value' },
          { name: 'title', type: 'text', nullable: false, representation: 'value' },
          { name: 'assignee', type: 'text', nullable: true, representation: 'value' },
          { name: 'notes', type: 'blob', nullable: true, representation: 'payload', format: 'doc' },
          { name: 'done', type: 'integer', nullable: false, representation: 'value' },
          { name: 'votes', type: 'integer', nullable: false, representation: 'counter' },
          { name: 'weight', type: 'real', nullable: true, representation: 'value' },
          { name: 'progress', type: 'real', nullable: false, representation: 'value' },
          { name: 'tags', type: 'text', nullable: false, representation: 'set' },
          { name: 'fields', type: 'text', nullable: false, representation: 'map' },
        ],
        paged: false,
      },
      {
        name: 'messages',
        key: ['id'],
        columns: [
          { name: 'id', type: 'text', nullable: false, representation: 'value' },
          { name: 'channelId', type: 'text', nullable: false, representation: 'value' },
          { name: 'body', type: 'text', nullable: false, representation: 'value' },
        ],
        partitionBy: 'channelId',
        paged: true,
      },
      {
        name: 'reactions',
        key: ['messageId', 'userId', 'emoji'],
        columns: [
          { name: 'messageId', type: 'text', nullable: false, representation: 'value' },
          { name: 'userId', type: 'text', nullable: false, representation: 'value' },
          { name: 'emoji', type: 'text', nullable: false, representation: 'value' },
        ],
        paged: false,
        parent: { table: 'messages', by: ['messageId'] },
      },
    ],
  })
  assert.equal(d.format, 1)
  assert.equal(d.digest, digest(d.manifest))
  assert.deepEqual(d.formats, [doc])
  assert.deepEqual(Object.keys(d.schema), Object.keys(schema), 'the tables, and nothing else that the file exports')
  for (const [name, table] of Object.entries(schema)) assert.equal(d.schema[name as keyof typeof schema], table)
  // What is the server's alone is beside the contract, not in it.
  assert.deepEqual(Object.keys(d.resolutions.tasks!).sort(), ['assignee', 'done', 'progress'])
})

test('to Drizzle a synced table is the table it was', () => {
  const plain = messages()
  const said = synced(plain, (t) => ({ partitionBy: t.channelId }))
  assert.equal(said, plain)
  const row: typeof plain.$inferSelect = { id: 'a', channelId: 'b', body: 'c' } satisfies typeof said.$inferInsert
  assert.deepEqual(getTableConfig(said), getTableConfig(plain))
  assert.deepEqual([new QueryBuilder().select().from(said).toSQL(), Object.keys(said)], [new QueryBuilder().select().from(messages()).toSQL(), Object.keys(messages())])
  assert.ok(row)
  assert.throws(() => synced(said), /messages: it was given to `synced` already/)
})

test('how a value is resolved is no part of the contract: changing it leaves the digest as it was', () => {
  const with_ = (columnStrategies: Parameters<typeof synced<ReturnType<typeof tasks>>>[1] & object) => define('a', { tasks: synced(tasks(), columnStrategies) })
  const plain = with_({})
  for (const progress of [resolve.max(), resolve.min(), resolve.first(), resolve(() => 1), resolve.rejectConflict(), resolve.latestEdit()]) assert.deepEqual(with_({ columnStrategies: { progress } }).manifest, plain.manifest)
  for (const done of [resolve.any(), resolve.all()]) assert.equal(with_({ columnStrategies: { done } }).digest, plain.digest)
  // How a write is represented is: a counter is another contract.
  assert.notEqual(with_({ columnStrategies: { votes: counter() } }).digest, plain.digest)
})

test('the first value may be asked to stand in a column of any type, null or not', () => {
  const claims = synced(sqliteTable('claims', { id: text().primaryKey(), by: text(), madeBy: text('made_by').notNull(), at: real(), photo: blob() }), {
    columnStrategies: { by: resolve.first(), madeBy: resolve.first(), at: resolve.first(), photo: resolve.first() },
  })
  // By the names the database has.
  assert.deepEqual(Object.keys(define('a', { claims }).resolutions.claims!), ['by', 'made_by', 'at', 'photo'])
})

test('a resolution is a function of what is held and what arrives', () => {
  const to = (strategy: { resolution: unknown }, current: unknown, incoming: unknown, conflict = true) => (strategy.resolution as (w: object) => unknown)({ current, incoming, conflict })
  assert.equal(to(resolve.rejectConflict(), 1, 2, false), 2)
  assert.ok(to(resolve.rejectConflict(), 1, 2) instanceof Rejected)
  assert.deepEqual([to(resolve.first(), null, 2), to(resolve.first(), 0, 2)], [2, 0])
  assert.deepEqual([to(resolve.max(), 1, 2), to(resolve.max(), 2, 1), to(resolve.min(), 1, 2)], [2, 2, 1])
  assert.deepEqual([to(resolve.any(), true, false), to(resolve.any(), false, false), to(resolve.all(), true, false), to(resolve.all(), true, true)], [true, false, false, true])
  const taken = resolve<string | null>(({ current, incoming }) => (current === null ? incoming : reject('someone has taken it')))
  assert.deepEqual([to(taken, null, 'a'), to(taken, 'b', 'a')], ['a', reject('someone has taken it')])
  // The one that needs the time of an edit is the actor's own to work out.
  assert.equal(resolve.latestEdit().resolution, 'latestEdit')
})

test('an attachment column is marked in the contract, and is text', () => {
  const files = () => sqliteTable('files', { id: text().primaryKey(), file: text({ mode: 'json' }).$type<Reference>(), kept: text({ mode: 'json' }).$type<Reference>().notNull(), size: integer() })
  const made = define('a', { files: synced(files(), { columnStrategies: { file: attachment(), kept: attachment() } }) })
  const column = (name: string) => made.manifest.tables[0]!.columns.find((c) => c.name === name)
  assert.deepEqual(column('file'), { name: 'file', type: 'text', nullable: true, representation: 'value', attachment: true })
  assert.deepEqual(column('kept'), { name: 'kept', type: 'text', nullable: false, representation: 'value', attachment: true })
  // @ts-expect-error a reference is not a number
  assert.throws(() => define('a', { files: synced(files(), { columnStrategies: { size: attachment() } }) }), /"size" is an attachment, so it is text/)
})

test('what cannot be synced is refused when the definition is made, and most of it by the types before that', () => {
  const bad = (schema: Record<string, unknown>, message: RegExp) => assert.throws(() => define('a', schema), message)

  assert.throws(() => define('Work space', {}), /actor's name/)
  bad({ t: synced(sqliteTable('no_key', { a: text() })) }, /primary key/)
  bad({ t: synced(sqliteTable('odd', { id: text().primaryKey(), n: numeric() })) }, /stored as numeric/)
  const wide = (n: number) => synced(sqliteTable('wide', { id: text().primaryKey(), ...Object.fromEntries(Array.from({ length: n - 1 }, (_, i) => [`c${i}`, text()])) }))
  bad({ t: wide(97) }, /it has 97 columns, and here a synced table has at most 96/)
  define('a', { t: wide(96) })
  // The server's own columns are counted with the app's: one more on a table whose rows are followed, and on one that follows.
  const followed = (n: number) => sqliteTable('followed', { id: text().primaryKey(), ...Object.fromEntries(Array.from({ length: n - 1 }, (_, i) => [`c${i}`, text()])) })
  const follows = (n: number) => sqliteTable('follows', { id: text().primaryKey(), of: text().notNull(), ...Object.fromEntries(Array.from({ length: n - 2 }, (_, i) => [`c${i}`, text()])) })
  const pair = (many: number, few: number) => {
    const top = synced(followed(many))
    return { top, under: synced(follows(few), (t) => ({ parent: { table: top, by: t.of } })) }
  }
  define('a', pair(95, 95))
  bad(pair(96, 3), /followed: it has 96 columns, and here a synced table has at most 95/)
  bad(pair(3, 96), /follows: it has 96 columns, and here a synced table has at most 95/)
  bad({ t: synced(sqliteTable('named', { id: text().primaryKey(), _mofu_version: integer() })) }, /"_mofu_version" begins with _mofu_/)

  // A device names a row by its key as JSON, which holds no bytes: so it could not write the row.
  bad({ t: synced(sqliteTable('named', { id: blob().primaryKey(), n: integer() })) }, /"id" is bytes/)
  // @ts-expect-error a column of another table
  bad({ t: synced(messages(), { partitionBy: tasks().id }) }, /a column of another table/)
  bad({ t: synced(tasks(), (t) => ({ partitionBy: t.assignee })) }, /never null/)
  bad({ t: synced(tasks(), (t) => ({ partitionBy: t.votes, columnStrategies: { votes: counter() } })) }, /takes no strategy/)
  bad({ t: synced(tasks(), { columnStrategies: { id: resolve.rejectConflict() } }) }, /in the key/)
  // @ts-expect-error no such column
  bad({ t: synced(tasks(), { columnStrategies: { titel: resolve.first() } }) }, /tasks: it has no column "titel"/)
  // @ts-expect-error no such word
  synced(tasks(), { pagd: true })
  // @ts-expect-error a counter is never null
  bad({ t: synced(tasks(), { columnStrategies: { weight: counter() } }) }, /counter/)
  // @ts-expect-error nor text
  bad({ t: synced(tasks(), { columnStrategies: { title: counter() } }) }, /counter/)
  // @ts-expect-error
  bad({ t: synced(tasks(), { columnStrategies: { weight: resolve.max() } }) }, /never null/)
  // @ts-expect-error
  bad({ t: synced(tasks(), { columnStrategies: { title: resolve.min() } }) }, /a number/)
  // @ts-expect-error
  bad({ t: synced(tasks(), { columnStrategies: { title: resolve.any() } }) }, /an integer/)
  // @ts-expect-error
  bad({ t: synced(tasks(), { columnStrategies: { votes: set() } }) }, /a set, so it is text/)
  // @ts-expect-error
  bad({ t: synced(tasks(), { columnStrategies: { assignee: map() } }) }, /a map, so it is text/)
  // @ts-expect-error
  bad({ t: synced(tasks(), { columnStrategies: { title: doc } }) }, /a document, so it is a blob/)
  const two = sqliteTable('two', { id: text().primaryKey(), a: blob({ mode: 'buffer' }), b: blob({ mode: 'buffer' }) })
  bad({ t: synced(two, { columnStrategies: { a: doc, b: { ...doc, merge: (a) => a } } }) }, /two formats/)

  const parent = synced(messages())
  const child = (sync: Parameters<typeof synced<ReturnType<typeof reactions>>>[1]) => synced(reactions(), sync)
  // @ts-expect-error the parent is not synced
  bad({ local, t: child((t) => ({ parent: { table: local, by: t.messageId } })) }, /local_only, is not a synced table/)
  bad({ t: child((t) => ({ parent: { table: parent, by: t.messageId } })) }, /messages, is not a synced table of this schema/)
  bad({ parent, t: child((t) => ({ parent: { table: parent, by: [t.messageId, t.userId] } })) }, /key has 1 column/)
  bad({ parent, t: child((t) => ({ paged: true, parent: { table: parent, by: t.messageId } })) }, /neither partitioned nor paged/)
  // @ts-expect-error a column of another table
  bad({ parent, t: child({ parent: { table: parent, by: parent.id } }) }, /a column of another table/)
  const own = messages()
  bad({ t: synced(own, (t) => ({ parent: { table: own as never, by: t.channelId } })) }, /messages: it is its own parent/)
})
