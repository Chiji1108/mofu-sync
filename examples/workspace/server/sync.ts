import { copy, define } from '@mofu-sync/drizzle'
import * as personSchema from './person-schema.ts'
import { myTasks } from './person-schema.ts'
import * as schema from './schema.ts'
import { tasks } from './schema.ts'

// The two kinds of sync actor. `mofu generate` writes them out for every client.
export const workspace = define('workspace', schema)
export const person = define('person', personSchema)

// What one actor keeps of the other's rows. Said once, and given to both.

// A person's tasks, out of every workspace, in their own actor: `tasks.assignee` names it.
export const assigned = copy('assigned', {
  from: tasks,
  into: myTasks,
  actor: tasks.assignee,
  source: myTasks.workspace,
  columns: { taskId: tasks.id, title: tasks.title, done: tasks.done },
})
