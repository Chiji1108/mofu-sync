/** @jsxImportSource @solidjs/web */
import { useQuery, useRequest } from '@mofu-sync/solid'
import { createMemo, createSignal, For, Show } from 'solid-js'
import { notes } from '../../generated/mofu.ts'
import { overview, save, visit, type Database } from '../notebook.ts'

export function Notes(props: { db: Database }) {
  const [book, select] = createSignal('home')
  const home = createMemo(() => book() ? props.db.notebook(book()) : null)
  const [term, search] = createSignal('')
  const rows = createMemo(() => home()?.from(notes).orderBy(notes.c.title.asc()))
  const { data, status } = useQuery(() => term() ? rows()?.where(notes.search(term())) : rows())
  const summary = useRequest(() => home()?.request(overview))
  const label = createMemo(() => {
    const current = summary()
    return current.state === 'ready' ? current.value : current.state
  })
  return (
    <>
      <select aria-label="Notebook" value={book()} onChange={e => { search(''); select(e.currentTarget.value) }}>
        <option value="home">Home</option>
        <option value="work">Work</option>
        <option value="">Close notebook</option>
      </select>
      <Show keyed when={home()}>{notebook => (
        <form onSubmit={e => save(e, notebook)}>
          <input aria-label="Note title" placeholder="Write a note" required />
          <button>Add</button>
          <p role="alert" />
        </form>
      )}</Show>
      <input type="search" aria-label="Search notes" placeholder="Search title or draft" value={term()} onInput={e => search(e.currentTarget.value)} disabled={!home()} />
      <output>{label()}</output>
      <ul data-status={status()}>
        <For each={data()}>{note => (
          <li>
            <button onClick={() => visit(home(), note.id)}>{note.title} <span>{note.views}</span></button>
          </li>
        )}</For>
      </ul>
    </>
  )
}
