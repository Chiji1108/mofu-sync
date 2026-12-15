import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { pending } from '@mofu-sync/drizzle'
import { and, eq } from 'drizzle-orm'
import { useState } from 'react'
import { useReactiveQuery } from 'sqlocal/react'
import { client, db } from './db.ts'
import { tasks } from './schema.ts'
import { addTask, remove, setDone, vote } from './tasks.ts'
import { useWorkspace } from './workspace.ts'

export function Tasks() {
  const { name } = useWorkspace()
  // Reading is the app's own. The query runs again whenever the table
  // changes, whoever changed it.
  const { data } = useReactiveQuery(client, db.select().from(tasks).where(eq(tasks.workspace, name)))
  // Those with a change the server has not answered.
  const { data: waiting } = useReactiveQuery(
    client,
    db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.workspace, name), pending(tasks, tasks.workspace))),
  )
  const [title, setTitle] = useState('')

  return (
    <section className="flex flex-col gap-3">
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (!title.trim()) return
          void addTask(name, title)
          setTitle('')
        }}
      >
        <Input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="A task" />
      </form>
      <ul className="flex flex-col gap-2">
        {data.map((task) => (
          <li key={task.id} className="flex items-center gap-2 text-sm">
            <Checkbox checked={Boolean(task.done)} onCheckedChange={(done) => void setDone(task.id, done)} />
            <span className="flex-1">{task.title}</span>
            {waiting.some((w) => w.id === task.id) && <span className="text-muted-foreground">not synced yet</span>}
            <Button variant="outline" size="sm" onClick={() => void vote(task.id)}>
              ▲ {task.votes}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void remove(task.id)}>
              Delete
            </Button>
          </li>
        ))}
      </ul>
    </section>
  )
}
