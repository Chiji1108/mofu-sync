import { useLive } from '@mofu-sync/react'
import { desc, eq } from 'drizzle-orm'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useReactiveQuery } from 'sqlocal/react'
import { client, db, device } from './db.ts'
import { todos } from './schema.ts'
import { everyone, sync } from './sync.ts'

// Ordinary writes with Drizzle. Nothing here is Mofu's but the name of the list a row is in.
const add = async (title: string) => void (await db.insert(todos).values({ list: everyone.id, id: crypto.randomUUID(), title, createdAt: Date.now() }))
const setDone = async (id: string, done: boolean) => void (await db.update(todos).set({ done }).where(eq(todos.id, id)))
const remove = async (id: string) => void (await db.delete(todos).where(eq(todos.id, id)))

const says = { connecting: 'Connecting…', offline: 'Offline: changes are kept, and sent later', syncing: 'Syncing…', synced: 'Up to date' } as Record<string, string>

function App() {
  // An ordinary read too. SQLocal runs it again whenever the table changes, whoever changed it: this tab, or the server.
  const { data } = useReactiveQuery(client, db.select().from(todos).orderBy(desc(todos.createdAt)))
  const connection = useLive(everyone.connection)
  // Whether something written here has not been answered by the server yet.
  const waiting = useLive(sync.pending).length > 0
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
