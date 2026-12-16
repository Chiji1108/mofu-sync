import type { Reference } from '@mofu-sync/drizzle'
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

// How far each person has read each channel: the `arrival` of the last
// message they have seen. A row is sent to the one it is of only.
export const reads = sqliteTable(
  'reads',
  {
    channelId: text().notNull(),
    userId: text().notNull(),
    readTo: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.channelId, t.userId] })],
)

// What the app keeps of a photo or a video beside its bytes.
export type Media = { width?: number; height?: number; seconds?: number }

// A file of a message: a photo, a video, a recording, a document. Its
// bytes are in R2, and the row holds a reference to them. The row is with
// everyone as soon as it is written; its bytes follow.
export const files = sqliteTable('files', {
  id: text().primaryKey(),
  messageId: text().notNull(),
  kind: text({ enum: ['image', 'video', 'audio', 'file'] }).notNull(),
  file: text({ mode: 'json' }).$type<Reference<Media>>().notNull(),
  // A small image to show first. The device that sent the file made it.
  poster: text({ mode: 'json' }).$type<Reference>(),
})

// Not synced: whose own actor is still to hear that their tasks here changed, and at which version the last of it was.
export const tell = sqliteTable('tell', {
  person: text().primaryKey(),
  version: integer().notNull(),
})
