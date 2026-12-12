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
