import { integer, text } from 'drizzle-orm/sqlite-core'

// The columns of a todo, which the server and the browser both have.
export const todo = {
  id: text().primaryKey(),
  title: text().notNull(),
  done: integer({ mode: 'boolean' }).notNull().default(false),
  createdAt: integer().notNull(),
}
