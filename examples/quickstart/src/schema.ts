import { sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { todo } from '../columns.ts'

// The browser's table: the server's columns, and one more that says which list a row belongs to. A device may hold many lists.
export const todos = sqliteTable('todos', { list: text(), ...todo })
