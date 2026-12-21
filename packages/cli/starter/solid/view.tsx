import { useQuery } from '@mofu-sync/solid'
import { render } from '@solidjs/web'
import { For } from 'solid-js'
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
        <For each={data()}>{task => (
          <li>
            <label>
              <input type="checkbox" checked={task.done} onChange={() => toggle(task)} />
              <span>{task.title}</span>
            </label>
          </li>
        )}</For>
      </ul>
      <output>{status() === 'ready' ? data().filter(t => !t.done).length + ' remaining' : 'Loading…'}</output>
    </>
  )
}

render(() => <App />, document.getElementById('app')!)
