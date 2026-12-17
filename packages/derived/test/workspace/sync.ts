import { define, synced } from '@mofu-sync/drizzle'
import { copy } from '@mofu-sync/durable-objects'
import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import * as personSchema from '../../../../examples/workspace/server/person-schema.ts'
import * as schema from '../../../../examples/workspace/server/schema.ts'
import { messages, tasks } from '../../../../examples/workspace/server/schema.ts'

// The example app's two sync actors, with what its server works out by hand said with `derived` and `copy` instead: to see
// what an app's own code becomes. Its tables and its checks are the example's own.

// How many of each reaction a message has. Rows of the message's: sent with it, deleted with it.
export const reactionCounts = synced(
  sqliteTable('reaction_counts', { messageId: text().notNull(), emoji: text().notNull(), count: integer().notNull() }, (t) => [primaryKey({ columns: [t.messageId, t.emoji] })]),
  (t) => ({ parent: { table: messages, by: t.messageId } }),
)
// How many messages of a channel someone has not read. A row for each member, sent to them alone.
export const unreads = synced(sqliteTable('unreads', { channelId: text().notNull(), userId: text().notNull(), unread: integer().notNull() }, (t) => [primaryKey({ columns: [t.channelId, t.userId] })]))

const { tell: _, ...tables } = schema
export const workspace = define('workspace', { ...tables, reactionCounts, unreads })
export const person = define('person', personSchema)

// A person's tasks, out of every workspace: kept in their own actor. Said once, for both ends.
export const assigned = copy('assigned', { from: tasks, into: personSchema.myTasks, actor: tasks.assignee, source: personSchema.myTasks.workspace, columns: { taskId: tasks.id, title: tasks.title, done: tasks.done } })
