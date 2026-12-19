import { sqliteTable, text } from 'drizzle-orm/sqlite-core'
import * as columns from '../columns.ts'

// The server's tables, and in each one column more: the sync actor a row belongs to, here the person's own. A row that has
// none is on this device alone.
const person = text()

export const lists = sqliteTable('lists', { person, ...columns.list })
export const todos = sqliteTable('todos', { person, ...columns.todo })
