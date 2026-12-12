import { blob, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'

// One workspace's sync actor. Each device declares the same tables in its own library.

export const members = sqliteTable('members', {
  userId: text().primaryKey(),
  role: text({ enum: ['owner', 'member'] }).notNull(),
})

export const tasks = sqliteTable('tasks', {
  id: text().primaryKey(), // made on the device
  title: text().notNull(),
  assignee: text(),
  notes: blob().$type<Uint8Array>(), // a Yjs document
  done: integer({ mode: 'boolean' }).notNull().default(false),
  votes: integer().notNull().default(0),
})

export const channels = sqliteTable('channels', {
  id: text().primaryKey(),
  name: text().notNull(),
})

export const messages = sqliteTable('messages', {
  id: text().primaryKey(),
  channelId: text().notNull(),
  author: text().notNull(),
  body: text().notNull(),
})

// Whom each person has blocked. A row is sent to the one who made it only.
export const blocks = sqliteTable(
  'blocks',
  {
    blocker: text().notNull(),
    blocked: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.blocker, t.blocked] })],
)

export const reactions = sqliteTable(
  'reactions',
  {
    messageId: text().notNull(),
    userId: text().notNull(),
    emoji: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.messageId, t.userId, t.emoji] })],
)
