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
