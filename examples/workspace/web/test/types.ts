// Type-check only. Keep the generated client examples and the invalid calls
// together so widening a generic parameter causes CI to fail.
import { add } from '@mofu-sync/orm'
import { usePartition } from '@mofu-sync/react'
import { messages, myTasks, open, tasks, unsaved, workspace } from '../src/sync.gen.ts'

declare const db: Awaited<ReturnType<typeof open>>
const group = db.actor(workspace, 'team')
group.partition(messages, 'development')
// @ts-expect-error Messages require a channel.
group.partition(messages)
// @ts-expect-error Tasks are always held in full.
group.partition(tasks)
// @ts-expect-error My tasks belong to the person actor.
group.partition(myTasks)
void group.loadRows(messages, [{ id: 'm' }])
// @ts-expect-error Identify messages by their id.
void group.loadRows(messages, [{ body: 'm' }])
// @ts-expect-error Unsaved drafts stay on this device.
void group.loadRows(unsaved, [{ id: 'm' }])

const channel = usePartition(group.partition(messages, 'development'))
void channel.loadNewest()
// @ts-expect-error A range is required.
void channel.loadNewer()
// @ts-expect-error Pass an arrival version.
void channel.loadAround('m')

void db.insert(tasks, { workspace: 'team', id: 'a', title: 'Typed' })
// @ts-expect-error Required workspace.
void db.insert(tasks, { id: 'a', title: 'Typed' })
// @ts-expect-error A string cannot stand in for an extension.
void db.insert(tasks, { workspace: 'team', id: 'a', title: 'Typed', notes: 'oops' })
void db
  .from(tasks)
  .where({ done: true })
  .update({ votes: add(1) })
// @ts-expect-error A votes filter takes a number.
db.from(tasks).where({ votes: 'many' })
// @ts-expect-error The predicate belongs to a different table.
db.from(tasks).where(messages.c.author.eq('me'))
void db
  .from(tasks)
  .where({ id: 'a' })
  // @ts-expect-error A patch cannot add to a string.
  .update({ title: add(1) })
// @ts-expect-error A title has a string value.
tasks.c.title.eq(1)
db.onFailedChange((failure) => {
  if (failure.table === 'messages' && failure.change === 'insert') failure.values.body satisfies string
  // @ts-expect-error Tasks have no body.
  if (failure.table === 'tasks' && failure.change === 'insert') failure.values.body
})
