import { useState } from 'react'
import { useReactiveQuery } from 'sqlocal/react'
import { client, db } from './db.ts'
import { tasks } from './schema.ts'
import { addTask, remove, setDone, vote } from './tasks.ts'

export function Tasks() {
  // Reading is the app's own. The query runs again whenever the table
  // changes, whoever changed it.
  const { data } = useReactiveQuery(client, db.select().from(tasks))
  const [title, setTitle] = useState('')

  return (
    <section>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (!title.trim()) return
          void addTask(title)
          setTitle('')
        }}
      >
        <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="A task" />
      </form>
      <ul>
        {data.map((task) => (
          <li key={task.id}>
            <input
              type="checkbox"
              checked={Boolean(task.done)}
              onChange={(event) => void setDone(task.id, event.target.checked)}
            />
            {task.title}
            <button onClick={() => void vote(task.id)}>▲ {task.votes}</button>
            <button onClick={() => void remove(task.id)}>Delete</button>
          </li>
        ))}
      </ul>
    </section>
  )
}
