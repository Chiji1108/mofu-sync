import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blob, integer, numeric, primaryKey, real, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { digest } from '@mofu-sync/definition'
import { all, any, attachment, column, counter, define, first, type Reference, map, max, min, replace, server, set } from '../src/index.ts'

const messages = sqliteTable('messages', { id: text().primaryKey(), channelId: text().notNull(), body: text().notNull() })
const reactions = sqliteTable(
  'reactions',
  { messageId: text().notNull(), userId: text().notNull(), emoji: text().notNull() },
  (t) => [primaryKey({ columns: [t.messageId, t.userId, t.emoji] })],
)
const tasks = sqliteTable('tasks', {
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
const schema = { messages, reactions, tasks, local }

const doc = { representation: 'payload' as const, format: 'doc', merge: (a: Buffer, _b: Buffer) => a }

test('a definition is read from the tables: names, keys, types, and the strategies that were said', () => {
  const d = define({
    actor: 'workspace',
    schema,
    tables: {
      tasks: {
        columns: [
          column(tasks.assignee, replace({ onConflict: 'reject' })),
          column(tasks.done, server()),
          column(tasks.notes, doc),
          column(tasks.votes, counter()),
          column(tasks.progress, max()),
          column(tasks.tags, set()),
          column(tasks.fields, map()),
        ],
      },
      messages: { partitionBy: messages.channelId, paged: true },
      reactions: { follows: { table: messages, by: [reactions.messageId] } },
    },
  })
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
        follows: { table: 'messages', by: ['messageId'] },
      },
    ],
  })
  assert.equal(d.format, 1)
  assert.equal(d.digest, digest(d.manifest))
  assert.deepEqual(d.formats, [doc])
  assert.equal(d.schema, schema)
  // What is the server's alone is beside the contract, not in it.
  assert.deepEqual(d.resolutions, { tasks: { assignee: 'reject', done: 'server', progress: 'max' } })
})

test('how a value is resolved is no part of the contract: changing it leaves the digest as it was', () => {
  const with_ = (...columns: object[]) =>
    define({ actor: 'a', schema, tables: { tasks: { columns: columns.map((s, i) => column([tasks.progress, tasks.done][i]!, s as never)) } } })
  const plain = define({ actor: 'a', schema, tables: { tasks: {} } })
  for (const d of [with_(max()), with_(min()), with_(first()), with_(replace(), first()), with_(server()), with_(replace({ onConflict: 'reject' })), with_(replace({ onConflict: 'latestEdit' })), with_(replace({ onConflict: 'overwrite' })), with_(replace(), any()), with_(replace(), all())]) {
    assert.equal(d.digest, plain.digest)
    assert.deepEqual(d.manifest, plain.manifest)
  }
  // How a write is represented is: a counter is another contract.
  assert.notEqual(define({ actor: 'a', schema, tables: { tasks: { columns: [column(tasks.votes, counter())] } } }).digest, plain.digest)
})

test('the first value may be asked to stand in a column of any type, null or not', () => {
  const claims = sqliteTable('claims', { id: text().primaryKey(), by: text(), madeBy: text().notNull(), at: real(), photo: blob() })
  const d = define({ actor: 'a', schema: { claims }, tables: { claims: { columns: [column(claims.by, first()), column(claims.madeBy, first()), column(claims.at, first()), column(claims.photo, first())] } } })
  assert.deepEqual(d.resolutions, { claims: { by: 'first', madeBy: 'first', at: 'first', photo: 'first' } })
})

test('an attachment column is marked in the contract, and is text', () => {
  const files = sqliteTable('files', { id: text().primaryKey(), file: text({ mode: 'json' }).$type<Reference>(), kept: text({ mode: 'json' }).$type<Reference>().notNull(), size: integer() })
  const made = define({ actor: 'a', schema: { files }, tables: { files: { columns: [column(files.file, attachment({ onConflict: 'reject' }))] } } })
  assert.deepEqual(made.manifest.tables[0]!.columns.find((c) => c.name === 'file'), { name: 'file', type: 'text', nullable: true, representation: 'value', attachment: true })
  assert.deepEqual(made.resolutions, { files: { file: 'reject' } })
  const kept = define({ actor: 'a', schema: { files }, tables: { files: { columns: [column(files.kept, attachment())] } } })
  assert.deepEqual(kept.manifest.tables[0]!.columns.find((c) => c.name === 'kept'), { name: 'kept', type: 'text', nullable: false, representation: 'value', attachment: true })
  // @ts-expect-error a reference is not a number
  assert.throws(() => define({ actor: 'a', schema: { files }, tables: { files: { columns: [column(files.size, attachment())] } } }), /"size" is an attachment, so it is text/)
})

test('what cannot be synced is refused when the definition is made', () => {
  const bad = (tables: object, message: RegExp) => assert.throws(() => define({ actor: 'a', schema, tables } as never), message)
  const noKey = sqliteTable('no_key', { a: text() })
  const odd = sqliteTable('odd', { id: text().primaryKey(), n: numeric() })
  const more = (extra: object, tables: object, message: RegExp) =>
    assert.throws(() => define({ actor: 'a', schema: { ...schema, ...extra }, tables } as never), message)

  assert.throws(() => define({ actor: 'Work space', schema, tables: {} }), /actor's name/)
  bad({ nothing: {} }, /not one of the schema's tables/)
  more({ noKey }, { noKey: {} }, /primary key/)
  more({ odd }, { odd: {} }, /stored as numeric/)
  const wide = (n: number) => sqliteTable(`wide${n}`, { id: text().primaryKey(), ...Object.fromEntries(Array.from({ length: n - 1 }, (_, i) => [`c${i}`, text()])) })
  more({ wide: wide(98) }, { wide: {} }, /at most 97 columns, and this one has 98/)
  define({ actor: 'a', schema: { wide: wide(97) }, tables: { wide: {} } })
  bad({ messages: { partitionBy: tasks.id } }, /a column of another table/)
  bad({ tasks: { columns: [column(messages.body, replace({ onConflict: 'reject' }))] } }, /a column of another table/)
  bad({ tasks: { columns: [column(tasks.title, replace({ onConflict: 'reject' })), column(tasks.title, replace())] } }, /two strategies/)
  bad({ tasks: { columns: [column(tasks.id, replace({ onConflict: 'reject' }))] } }, /in the key/)
  bad({ tasks: { columns: [column(tasks.weight as never, counter())] } }, /counter/)
  bad({ tasks: { columns: [column(tasks.title as never, counter())] } }, /counter/)
  bad({ tasks: { columns: [column(tasks.weight as never, max())] } }, /never null/)
  bad({ tasks: { columns: [column(tasks.title as never, min())] } }, /a number/)
  bad({ tasks: { columns: [column(tasks.title as never, any())] } }, /an integer/)
  bad({ tasks: { columns: [column(tasks.votes as never, set())] } }, /a set, so it is text/)
  bad({ tasks: { columns: [column(tasks.assignee as never, map())] } }, /a map, so it is text/)
  bad({ reactions: { follows: { table: messages, by: [reactions.messageId] } } }, /is not synced/)
  bad({ messages: {}, reactions: { follows: { table: messages, by: [reactions.messageId, reactions.userId] } } }, /key has 1 column/)
  bad({ messages: {}, reactions: { paged: true, follows: { table: messages, by: [reactions.messageId] } } }, /neither partitioned nor paged/)
  bad({ messages: {}, reactions: { follows: { table: messages, by: [messages.id] } } }, /a column of another table/)
  bad({ tasks: { columns: [column(tasks.notes, doc), column(tasks.title as never, { representation: 'payload', format: 'doc', merge: (a: never) => a })] } }, /two formats/)
})
