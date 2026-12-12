import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blob, integer, numeric, primaryKey, real, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { digest } from '@mofu-sync/definition'
import { counter, define, merge, onConflict } from '../src/index.ts'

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
})
const local = sqliteTable('local_only', { id: text().primaryKey() })
const schema = { messages, reactions, tasks, local }

const doc = { format: 'doc', merge: (a: Buffer, _b: Buffer) => a }

test('a definition is read from the tables: names, keys, types, and the rules that were said', () => {
  const d = define({
    actor: 'workspace',
    schema,
    tables: {
      tasks: { columns: [onConflict(tasks.assignee, 'reject'), onConflict(tasks.done, 'server'), merge(tasks.notes, doc), counter(tasks.votes)] },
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
          { name: 'id', type: 'text', nullable: false, rule: 'last' },
          { name: 'title', type: 'text', nullable: false, rule: 'last' },
          { name: 'assignee', type: 'text', nullable: true, rule: 'reject' },
          { name: 'notes', type: 'blob', nullable: true, rule: 'merge', format: 'doc' },
          { name: 'done', type: 'integer', nullable: false, rule: 'server' },
          { name: 'votes', type: 'integer', nullable: false, rule: 'counter' },
          { name: 'weight', type: 'real', nullable: true, rule: 'last' },
        ],
        paged: false,
      },
      {
        name: 'messages',
        key: ['id'],
        columns: [
          { name: 'id', type: 'text', nullable: false, rule: 'last' },
          { name: 'channelId', type: 'text', nullable: false, rule: 'last' },
          { name: 'body', type: 'text', nullable: false, rule: 'last' },
        ],
        partitionBy: 'channelId',
        paged: true,
      },
      {
        name: 'reactions',
        key: ['messageId', 'userId', 'emoji'],
        columns: [
          { name: 'messageId', type: 'text', nullable: false, rule: 'last' },
          { name: 'userId', type: 'text', nullable: false, rule: 'last' },
          { name: 'emoji', type: 'text', nullable: false, rule: 'last' },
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
  bad({ messages: { partitionBy: tasks.id } }, /a column of another table/)
  bad({ tasks: { columns: [onConflict(messages.body, 'reject')] } }, /a column of another table/)
  bad({ tasks: { columns: [onConflict(tasks.title, 'reject'), onConflict(tasks.title, 'last')] } }, /two rules/)
  bad({ tasks: { columns: [onConflict(tasks.id, 'reject')] } }, /in the key/)
  bad({ tasks: { columns: [counter(tasks.weight as never)] } }, /counter/)
  bad({ tasks: { columns: [counter(tasks.title as never)] } }, /counter/)
  bad({ reactions: { follows: { table: messages, by: [reactions.messageId] } } }, /is not synced/)
  bad({ messages: {}, reactions: { follows: { table: messages, by: [reactions.messageId, reactions.userId] } } }, /key has 1 column/)
  bad({ messages: {}, reactions: { paged: true, follows: { table: messages, by: [reactions.messageId] } } }, /neither partitioned nor paged/)
  bad({ messages: {}, reactions: { follows: { table: messages, by: [messages.id] } } }, /a column of another table/)
  bad({ tasks: { columns: [merge(tasks.notes, doc), merge(tasks.title as never, { format: 'doc', merge: (a: never) => a })] } }, /two formats/)
})
