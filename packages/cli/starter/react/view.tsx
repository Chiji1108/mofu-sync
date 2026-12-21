import { useQuery } from '@mofu-sync/react'
import { createRoot } from 'react-dom/client'
import { add, tasks, toggle } from './tasks.ts'

function App() {
  const { data, status } = useQuery(tasks)
  return (
    <>
      <form onSubmit={add}>
        <input type="text" aria-label="New task" placeholder="Add a task" required />
        <button>Add</button>
      </form>
      <ul>
        {data.map(task => (
          <li key={task.id}>
            <label>
              <input type="checkbox" checked={task.done} onChange={() => toggle(task)} />
              <span>{task.title}</span>
            </label>
          </li>
        ))}
      </ul>
      <output>{status === 'ready' ? data.filter(t => !t.done).length + ' remaining' : 'Loading…'}</output>
    </>
  )
}

createRoot(document.getElementById('app')!).render(<App />)
