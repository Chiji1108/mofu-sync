import { resolve, synced } from '@mofu-sync/drizzle'
import { sqliteTable } from 'drizzle-orm/sqlite-core'
import * as columns from '../columns.ts'

// A person's own sync actor: every list they have, on each device they sign in on.
export const lists = synced(sqliteTable('lists', columns.list))
export const todos = synced(sqliteTable('todos', columns.todo), { columnStrategies: { done: resolve.any() } })
