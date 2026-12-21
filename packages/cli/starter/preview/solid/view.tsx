import { useRequest } from '@mofu-sync/solid'
import { render } from '@solidjs/web'
import { createMemo, createSignal, For } from 'solid-js'
import { grid, tables, type Database } from './query.ts'

function App(props: { db: Database }) {
  const [index, select] = createSignal(0)
  const result = useRequest(() => props.db.request(tables[index()]!.read))
  const page = createMemo(() => grid(result()))
  return (
    <>
      <form>
        <select aria-label="Table" value={index()} onChange={e => select(Number(e.currentTarget.value))}>
          <For each={tables}>{(t, i) => <option value={i()}>{t.name}</option>}</For>
        </select>
        <output>{page().info}</output>
      </form>
      <div class="grid">
        <table>
          <thead><tr><For each={page().columns}>{c => <th>{c}</th>}</For></tr></thead>
          <tbody>
            <For each={page().rows}>{row => (
              <tr><For each={row}>{cell => <td>{cell}</td>}</For></tr>
            )}</For>
          </tbody>
        </table>
      </div>
    </>
  )
}

export function show(target: HTMLElement, db: Database) {
  return render(() => <App db={db} />, target)
}
