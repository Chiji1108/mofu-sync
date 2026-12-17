import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'

// The tables of packages/durable-objects/test/manifest.ts, as an app on a device has them.

const id = text().primaryKey()
const workspace = text()
export const tasks = sqliteTable('tasks', { id, title: text().notNull(), state: text().notNull().default('open'), votes: integer().notNull().default(0), workspace })
export const lines = sqliteTable('lines', { id, room: text().notNull(), body: text().notNull(), workspace })
export const marks = sqliteTable('marks', { line: text().notNull(), who: text().notNull(), workspace }, (t) => [primaryKey({ columns: [t.line, t.who] })])
export const schema = { tasks, lines, marks }
