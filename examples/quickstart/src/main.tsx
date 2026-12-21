import { useActor, useLive, useQuery } from '@mofu-sync/react'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { db, device } from './db.ts'
import { todos } from './sync.gen.ts'
import { everyone } from './sync.ts'

const add = (title: string) => db.insert(todos, { list: everyone.id, id: crypto.randomUUID(), title, createdAt: Date.now() })
const setDone = (id: string, done: boolean) => db.from(todos).where({ id }).update({ done })
const remove = (id: string) => db.from(todos).where({ id }).delete()

const says = {
  connecting: 'Connecting…',
  offline: 'Offline: changes are kept, and sent later',
  syncing: 'Syncing…',
  synced: 'Up to date',
} as Record<string, string>

function App() {
  const { data } = useQuery(() => db.from(todos).where({ list: everyone.id }).orderBy(todos.c.createdAt.desc()), [])
  const { connection } = useActor(everyone)
  const waiting = useLive(db.sync!.pending).length > 0
  const [title, setTitle] = useState('')
  const other = device === 'a' ? 'b' : 'a'

  return (
    <main>
      <h1>Todos</h1>
      <p className="status" data-connection={connection}>
        Device {device} · {says[connection] ?? connection}
        {waiting && ' · changes to send'}
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (title.trim()) void add(title.trim())
          setTitle('')
        }}
      >
        <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="What is to be done?" autoFocus />
      </form>
      <ul>
        {data.map((todo) => (
          <li key={todo.id}>
            <label>
              <input type="checkbox" checked={todo.done} onChange={(event) => void setDone(todo.id, event.target.checked)} />
              <span>{todo.title}</span>
            </label>
            <button onClick={() => void remove(todo.id)} aria-label={`Delete ${todo.title}`}>
              ×
            </button>
          </li>
        ))}
      </ul>
      <p>
        <a href={`?device=${other}`} target="_blank" rel="noreferrer">
          Open device {other} in another tab
        </a>
      </p>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
