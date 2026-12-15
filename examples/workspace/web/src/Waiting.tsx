import { pending } from '@mofu-sync/drizzle'
import { and, eq } from 'drizzle-orm'
import { useReactiveQuery } from 'sqlocal/react'
import { client, db } from './db.ts'
import { tasks } from './schema.ts'
import { useWorkspace } from './workspace.ts'

export function Waiting() {
  const { name } = useWorkspace()
  // Those with a change the server has not answered.
  const { data: waiting } = useReactiveQuery(
    client,
    db.select({ title: tasks.title }).from(tasks).where(and(eq(tasks.workspace, name), pending(tasks, tasks.workspace))),
  )
  if (waiting.length === 0) return null
  return <p className="text-sm text-muted-foreground">Not synced yet: {waiting.map((task) => task.title).join(', ')}</p>
}
