import type { Reference } from '@mofu-sync/drizzle'
import { customType, integer, text } from 'drizzle-orm/sqlite-core'

// The columns that the server and the browser both have. Each declares its tables from them.

// Drizzle's own `blob()` makes a Buffer of what it reads, which a browser does not have.
const bytes = customType<{ data: Uint8Array; driverData: ArrayBuffer | Uint8Array }>({ dataType: () => 'blob', fromDriver: (held) => new Uint8Array(held) })

export type Media = { width?: number; height?: number; seconds?: number }

export const member = { userId: text().notNull(), role: text({ enum: ['owner', 'member'] }).notNull() }
export const task = {
  id: text().primaryKey(), // made on the device
  title: text().notNull(),
  assignee: text(),
  notes: bytes(), // a Yjs document
  done: integer({ mode: 'boolean' }).notNull().default(false),
  votes: integer().notNull().default(0),
}
export const channel = { id: text().primaryKey(), name: text().notNull() }
export const message = { id: text().primaryKey(), channelId: text().notNull(), author: text().notNull(), body: text().notNull() }
export const block = { blocker: text().notNull(), blocked: text().notNull() }
export const reaction = { messageId: text().notNull(), userId: text().notNull(), emoji: text().notNull() }
// `readTo` is the `arrival` of the last message seen.
export const read = { channelId: text().notNull(), userId: text().notNull(), readTo: integer().notNull() }
// How many messages of a channel someone has not read: counted by the server.
export const unread = { channelId: text().notNull(), userId: text().notNull(), unread: integer().notNull() }
export const file = {
  id: text().primaryKey(),
  messageId: text().notNull(),
  kind: text({ enum: ['image', 'video', 'audio', 'file'] }).notNull(),
  file: text({ mode: 'json' }).$type<Reference<Media>>().notNull(),
  poster: text({ mode: 'json' }).$type<Reference>(), // a small image to show first
}
export const myTask = {
  workspace: text().notNull(),
  taskId: text().notNull(),
  title: text().notNull(),
  done: integer({ mode: 'boolean' }).notNull(),
}
