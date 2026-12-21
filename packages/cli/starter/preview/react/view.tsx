import { useRequest } from '@mofu-sync/react'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { grid, tables, type Database } from './query.ts'

function App({ db }: { db: Database }) {
  const [index, select] = useState(0)
  const result = useRequest(() => db.request(tables[index]!.read), [db, index])
  const { rows, columns, info } = grid(result)
  return (
    <>
      <form>
        <select aria-label="Table" value={index} onChange={e => select(Number(e.target.value))}>
          {tables.map((t, i) => <option key={t.name} value={i}>{t.name}</option>)}
        </select>
        <output>{info}</output>
      </form>
      <div className="grid">
        <table>
          <thead><tr>{columns.map(c => <th key={c}>{c}</th>)}</tr></thead>
          <tbody>{rows.map((row, i) => (
            <tr key={i}>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>
          ))}</tbody>
        </table>
      </div>
    </>
  )
}

export function show(target: HTMLElement, db: Database) {
  const root = createRoot(target)
  root.render(<App db={db} />)
  return () => root.unmount()
}
