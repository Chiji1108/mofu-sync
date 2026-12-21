// Compile-time contracts for the generated models. This module is not a Worker entry point.
import { actor, add, copy, resolve, type Mofu, type Options } from '@mofu-sync/durable-objects'
import { schema, table, text } from '@mofu-sync/orm/schema'
import { tasks, workspace, profiles, reactions, myTasks } from './schema.ts'

declare const ctx: DurableObjectState
declare const db: Mofu<typeof workspace.tables>
declare const options: Options<typeof workspace.tables>

db.insert(tasks, { id: 'a', title: 'Typed' })
db.update(tasks, { id: 'a' }, { votes: add(1) })
// @ts-expect-error Updates use the generated primary key.
db.update(tasks, { title: 'a' }, { done: true })
// @ts-expect-error Every component of a composite key is required.
db.delete(reactions, { messageId: 'm', userId: 'me' })
// @ts-expect-error This table belongs to the user actor.
db.delete(profiles, { id: 'me' })
// @ts-expect-error Text fields do not support addition.
db.update(tasks, { id: 'a' }, { title: add(1) })
// @ts-expect-error Provide one visibility rule.
db.insert(tasks, { id: 'a', title: 'Typed' }, { visibleTo: ['a'], hiddenFrom: ['b'] })
// @ts-expect-error An actor transaction cannot cross an await.
db.transaction(async () => {})
// @ts-expect-error The policy must cover all tables.
actor(ctx, workspace, { ...options, writes: { tasks: 'server' } })
// @ts-expect-error Policies run synchronously in the actor.
actor(ctx, workspace, { ...options, writes: { ...options.writes, tasks: async () => {} } })
// @ts-expect-error Only numeric columns have a maximum.
actor(ctx, workspace, { ...options, resolutions: { tasks: { title: resolve.max() } } })
copy('tasks', {
  from: tasks,
  into: myTasks,
  actor: 'assignee',
  source: 'workspace',
  // @ts-expect-error Copy compatible columns.
  columns: { taskId: 'id', title: 'done', done: 'done' },
})
// @ts-expect-error The partition must be a column of this table.
schema({ things: table({ id: text() }, { key: 'id', sync: { actor: 'group', partitionBy: 'unknown' } }) })
