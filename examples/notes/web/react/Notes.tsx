import { useQuery, useRequest } from '@mofu-sync/react'
import { useMemo, useState } from 'react'
import { notes } from '../../generated/mofu.ts'
import { overview, save, visit, type Database } from '../notebook.ts'

export function Notes({ db }: { db: Database }) {
  const [book, select] = useState('home')
  const home = useMemo(() => book ? db.notebook(book) : null, [db, book])
  const [term, search] = useState('')
  const rows = home?.from(notes).orderBy(notes.c.title.asc())
  const { data, status } = useQuery(term ? rows?.where(notes.search(term)) : rows)
  const summary = useRequest(() => home?.request(overview), [home])
  return (
    <>
      <select aria-label="Notebook" value={book} onChange={e => { search(''); select(e.target.value) }}>
        <option value="home">Home</option>
        <option value="work">Work</option>
        <option value="">Close notebook</option>
      </select>
      {home && (
        <form key={book} onSubmit={e => save(e, home)}>
          <input aria-label="Note title" placeholder="Write a note" required />
          <button>Add</button>
          <p role="alert" />
        </form>
      )}
      <input type="search" aria-label="Search notes" placeholder="Search title or draft" value={term} onChange={e => search(e.currentTarget.value)} disabled={!home} />
      <output>{summary.state === 'ready' ? summary.value : summary.state}</output>
      <ul data-status={status}>
        {data.map(note => (
          <li key={note.id}>
            <button onClick={() => visit(home, note.id)}>
              {note.title} <span>{note.views}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  )
}
