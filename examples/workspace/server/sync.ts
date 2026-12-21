import { copy } from '@mofu-sync/orm'
import { tasks, myTasks } from './schema.ts'

// One definition shared by sender and receiver. The recipient sees its
// own assigned tasks across workspaces, including edits and retractions.
export const assigned = copy('assigned', {
  from: tasks,
  into: myTasks,
  actor: 'assignee',
  source: 'workspace',
  columns: { taskId: 'id', title: 'title', done: 'done' },
})
