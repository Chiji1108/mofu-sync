import { primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import * as columns from '../../shared/columns.ts'

// The server's tables, and in each one column more: the sync actor a row belongs to, since this browser holds every
// workspace the person is in.

const workspace = text().notNull()

export const members = sqliteTable('members', { workspace, ...columns.member }, (t) => [primaryKey({ columns: [t.workspace, t.userId] })])
export const tasks = sqliteTable('tasks', { workspace, ...columns.task })
export const channels = sqliteTable('channels', { workspace, ...columns.channel })
export const messages = sqliteTable('messages', { workspace, ...columns.message })
export const blocks = sqliteTable('blocks', { workspace, ...columns.block }, (t) => [primaryKey({ columns: [t.workspace, t.blocker, t.blocked] })])
export const reactions = sqliteTable('reactions', { workspace, ...columns.reaction }, (t) => [primaryKey({ columns: [t.messageId, t.userId, t.emoji] })])
export const reads = sqliteTable('reads', { workspace, ...columns.read }, (t) => [primaryKey({ columns: [t.channelId, t.userId] })])
export const files = sqliteTable('files', { workspace, ...columns.file })
// Counted by the server, and sent to whom it is of alone: this device holds few of the messages.
export const unreads = sqliteTable('unreads', { workspace, ...columns.unread }, (t) => [primaryKey({ columns: [t.channelId, t.userId] })])

// What is this person's, from every workspace: the rows of their own sync actor.
export const myTasks = sqliteTable('my_tasks', { person: text().notNull(), ...columns.myTask }, (t) => [primaryKey({ columns: [t.workspace, t.taskId] })])

// What this person wrote and the server did not take, kept until they send it again or drop it. No definition names it.
export const unsaved = sqliteTable('unsaved', {
  id: text().primaryKey(), // the message's
  workspace: text().notNull(),
  channelId: text(), // null where it is an edit of a message that is there
  body: text().notNull(),
  reason: text().notNull(),
})
