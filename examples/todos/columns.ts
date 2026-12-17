import { integer, text } from 'drizzle-orm/sqlite-core'

// The columns that the server and the browser both have.
export const list = { id: text().primaryKey(), name: text().notNull() }
export const todo = {
  id: text().primaryKey(),
  listId: text().notNull(),
  title: text().notNull(),
  done: integer({ mode: 'boolean' }).notNull().default(false),
  createdAt: integer().notNull(),
}
