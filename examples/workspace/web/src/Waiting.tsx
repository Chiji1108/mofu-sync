import { isPending } from '@mofu-sync/orm'
import { useQuery } from '@mofu-sync/react'
import { db } from './db.ts'
import { tasks } from './schema.ts'
import { useWorkspace } from './workspace.ts'

export function Waiting() {
  const { id } = useWorkspace()
  // Those with a change the server has not answered.
  const { data: waiting } = useQuery(
    () => db.from(tasks).where({ workspace: id }).where(isPending(tasks)).select({ title: tasks.c.title }),
    [id],
  )
  if (waiting.length === 0) return null
  return <p className="text-sm text-muted-foreground">Not synced yet: {waiting.map((task) => task.title).join(', ')}</p>
}
