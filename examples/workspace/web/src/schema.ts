import { blob, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'

// The same tables as the server's, in the same library. Each has one
// column the server's does not: the workspace a row belongs to, since this
// browser holds every workspace the person is in.

export const tasks = sqliteTable('tasks', {
  id: text().primaryKey(), // made here, at random
  workspace: text().notNull(),
  title: text().notNull(),
  assignee: text(),
  notes: blob().$type<Uint8Array>(), // a Yjs document
  done: integer({ mode: 'boolean' }).notNull().default(false),
  votes: integer().notNull().default(0),
})

// What is this person's, from every workspace: the rows of their own
// sync actor, which the server fills. `person` is that actor's name.
export const myTasks = sqliteTable(
  'my_tasks',
  {
    person: text().notNull(),
    workspace: text().notNull(),
    taskId: text().notNull(),
    title: text().notNull(),
    done: integer({ mode: 'boolean' }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspace, t.taskId] })],
)

export const members = sqliteTable(
  'members',
  {
    workspace: text().notNull(),
    userId: text().notNull(),
    role: text({ enum: ['owner', 'member'] }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspace, t.userId] })],
)

export const channels = sqliteTable('channels', {
  id: text().primaryKey(),
  workspace: text().notNull(),
  name: text().notNull(),
})

export const blocks = sqliteTable(
  'blocks',
  {
    workspace: text().notNull(),
    blocker: text().notNull(),
    blocked: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspace, t.blocker, t.blocked] })],
)

export const messages = sqliteTable('messages', {
  id: text().primaryKey(),
  workspace: text().notNull(),
  channelId: text().notNull(),
  author: text().notNull(),
  body: text().notNull(),
})

export const reactions = sqliteTable(
  'reactions',
  {
    messageId: text().notNull(),
    userId: text().notNull(),
    emoji: text().notNull(),
    workspace: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.messageId, t.userId, t.emoji] })],
)
