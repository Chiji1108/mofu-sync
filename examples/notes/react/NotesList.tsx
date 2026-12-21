import type { ScopedSession } from '@mofu-sync/orm'
import { useQuery } from '@mofu-sync/react'
import { notes, type notebook } from '../generated/mofu.ts'

type Notebook = ScopedSession<typeof notebook>

export function NotesList({ home }: { home: Notebook }) {
  const { data, status } = useQuery(
    () => home.from(notes).orderBy(notes.c.title.asc()),
    [home],
  )
  if (status === 'loading') return <p>Loading…</p>
  return (
    <ul>
      {data.map((note) => (
        <li key={note.id}>
          {note.title} · {note.views}
        </li>
      ))}
    </ul>
  )
}
