import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { eq } from 'drizzle-orm'
import { useState } from 'react'
import { useReactiveQuery } from 'sqlocal/react'
import { client, db } from './db.ts'
import { Notes } from './Notes.tsx'
import { tasks } from './schema.ts'
import { addTask, remove, setDone, vote } from './tasks.ts'
import { useWorkspace } from './workspace.ts'

export function Tasks() {
  const { id } = useWorkspace()
  // Reading is the app's own. The query runs again whenever the table
  // changes, whoever changed it.
  const { data } = useReactiveQuery(client, db.select().from(tasks).where(eq(tasks.workspace, id)))
  const [title, setTitle] = useState('')
  const [open, setOpen] = useState<string>()

  return (
    <section className="flex flex-col gap-3">
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (!title.trim()) return
          void addTask(id, title)
          setTitle('')
        }}
      >
        <Input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="A task" />
      </form>
      <ul className="flex flex-col gap-2">
        {data.map((task) => (
          <li key={task.id} className="flex flex-wrap items-center gap-2 text-sm">
            <Checkbox checked={Boolean(task.done)} onCheckedChange={(done) => void setDone(task.id, done)} />
            <span className="flex-1">{task.title}</span>
            <Button variant="ghost" size="sm" onClick={() => setOpen(open === task.id ? undefined : task.id)}>
              {open === task.id ? 'Close notes' : 'Notes'}
            </Button>
            <Button variant="outline" size="sm" onClick={() => void vote(task.id)}>
              ▲ {task.votes}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void remove(task.id)}>
              Delete
            </Button>
            {open === task.id && <Notes taskId={task.id} />}
          </li>
        ))}
      </ul>
    </section>
  )
}
