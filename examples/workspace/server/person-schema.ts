import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'

// A person's own sync actor: what is theirs, across every workspace.

export const myTasks = sqliteTable(
  'my_tasks',
  {
    workspace: text().notNull(),
    taskId: text().notNull(),
    title: text().notNull(),
    done: integer({ mode: 'boolean' }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspace, t.taskId] })],
)

// Not synced: how far this actor has taken each workspace's tasks.
export const takenFrom = sqliteTable('taken_from', {
  workspace: text().primaryKey(),
  epoch: integer().notNull(),
  version: integer().notNull(),
})
