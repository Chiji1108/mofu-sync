import { synced } from '@mofu-sync/drizzle'
import { sqliteTable } from 'drizzle-orm/sqlite-core'
import { todo } from '../columns.ts'

// The server's table, in the SQLite of a Durable Object. `synced` says that devices hold it too.
export const todos = synced(sqliteTable('todos', todo))
