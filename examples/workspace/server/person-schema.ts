import { synced } from '@mofu-sync/drizzle'
import { primaryKey, sqliteTable } from 'drizzle-orm/sqlite-core'
import * as columns from '../shared/columns.ts'

// A person's own sync actor: what is theirs, across every workspace.
export const myTasks = synced(sqliteTable('my_tasks', columns.myTask, (t) => [primaryKey({ columns: [t.workspace, t.taskId] })]))
