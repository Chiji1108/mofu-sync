import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blob, integer, numeric, primaryKey, real, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { digest } from '@mofu-sync/definition'
import { all, any, attachment, column, counter, define, first, type Reference, map, max, min, reject, Rejected, replace, resolve, set } from '../src/index.ts'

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
          column(tasks.done, resolve(({ current, incoming, conflict }) => (conflict ? current || incoming : incoming))),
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
  assert.deepEqual(Object.keys(d.resolutions.tasks!).sort(), ['assignee', 'done', 'progress'])
})

test('how a value is resolved is no part of the contract: changing it leaves the digest as it was', () => {
  const with_ = (...columns: object[]) =>
    define({ actor: 'a', schema, tables: { tasks: { columns: columns.map((s, i) => column([tasks.progress, tasks.done][i]!, s as never)) } } })
  const plain = define({ actor: 'a', schema, tables: { tasks: {} } })
  for (const d of [with_(max()), with_(min()), with_(first()), with_(replace(), first()), with_(resolve(() => 1)), with_(replace({ onConflict: 'reject' })), with_(replace({ onConflict: 'latestEdit' })), with_(replace({ onConflict: 'overwrite' })), with_(replace(), any()), with_(replace(), all())]) {
    assert.equal(d.digest, plain.digest)
    assert.deepEqual(d.manifest, plain.manifest)
  }
  // How a write is represented is: a counter is another contract.
  assert.notEqual(define({ actor: 'a', schema, tables: { tasks: { columns: [column(tasks.votes, counter())] } } }).digest, plain.digest)
})

test('the first value may be asked to stand in a column of any type, null or not', () => {
  const claims = sqliteTable('claims', { id: text().primaryKey(), by: text(), madeBy: text().notNull(), at: real(), photo: blob() })
  const d = define({ actor: 'a', schema: { claims }, tables: { claims: { columns: [column(claims.by, first()), column(claims.madeBy, first()), column(claims.at, first()), column(claims.photo, first())] } } })
  assert.deepEqual(Object.keys(d.resolutions.claims!), ['by', 'madeBy', 'at', 'photo'])
})

test('a resolution is a function of what is held and what arrives', () => {
  const to = (strategy: { resolution: unknown }, current: unknown, incoming: unknown, conflict = true) => (strategy.resolution as (w: object) => unknown)({ current, incoming, conflict })
  assert.equal(to(replace(), 1, 2), 2)
  assert.equal(to(replace({ onConflict: 'reject' }), 1, 2, false), 2)
  assert.ok(to(replace({ onConflict: 'reject' }), 1, 2) instanceof Rejected)
  assert.deepEqual([to(first(), null, 2), to(first(), 0, 2)], [2, 0])
  assert.deepEqual([to(max(), 1, 2), to(max(), 2, 1), to(min(), 1, 2)], [2, 2, 1])
  assert.deepEqual([to(any(), true, false), to(any(), false, false), to(all(), true, false), to(all(), true, true)], [true, false, false, true])
  const taken = resolve<string | null>(({ current, incoming }) => (current === null ? incoming : reject('someone has taken it')))
  assert.deepEqual([to(taken, null, 'a'), to(taken, 'b', 'a')], ['a', reject('someone has taken it')])
  // The one that needs the time of an edit is the actor's own to work out.
  assert.equal(replace({ onConflict: 'latestEdit' }).resolution, 'latestEdit')
})

test('an attachment column is marked in the contract, and is text', () => {
  const files = sqliteTable('files', { id: text().primaryKey(), file: text({ mode: 'json' }).$type<Reference>(), kept: text({ mode: 'json' }).$type<Reference>().notNull(), size: integer() })
  const made = define({ actor: 'a', schema: { files }, tables: { files: { columns: [column(files.file, attachment({ onConflict: 'reject' }))] } } })
  assert.deepEqual(made.manifest.tables[0]!.columns.find((c) => c.name === 'file'), { name: 'file', type: 'text', nullable: true, representation: 'value', attachment: true })
  assert.deepEqual(Object.keys(made.resolutions.files!), ['file'])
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
  more({ wide: wide(97) }, { wide: {} }, /at most 96 columns, and this one has 97/)
  define({ actor: 'a', schema: { wide: wide(96) }, tables: { wide: {} } })
  bad({ messages: { partitionBy: tasks.id } }, /a column of another table/)
  bad({ tasks: { partitionBy: tasks.assignee } }, /never null/)
  bad({ tasks: { partitionBy: tasks.votes, columns: [column(tasks.votes, counter())] } }, /takes no strategy/)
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
  bad({ messages: { follows: { table: messages, by: [messages.channelId] } } }, /messages: it follows itself/)
  bad({ tasks: { follows: { table: messages, by: [tasks.title] } }, messages: { follows: { table: tasks, by: [messages.channelId] } } }, /it follows itself, or what follows it/)
  bad({ messages: {}, reactions: { paged: true, follows: { table: messages, by: [reactions.messageId] } } }, /neither partitioned nor paged/)
  bad({ messages: {}, reactions: { follows: { table: messages, by: [messages.id] } } }, /a column of another table/)
  bad({ tasks: { columns: [column(tasks.notes, doc), column(tasks.title as never, { representation: 'payload', format: 'doc', merge: (a: never) => a })] } }, /two formats/)
})
