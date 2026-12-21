<script lang="ts">
  import { useQuery, useRequest } from '@mofu-sync/svelte'
  import { notes } from '../../generated/mofu.ts'
  import { overview, save, visit, type Database } from '../notebook.ts'

  const { db }: { db: Database } = $props()
  let book = $state('home')
  const home = $derived(book ? db.notebook(book) : null)
  let term = $state('')
  const rows = $derived(home?.from(notes).orderBy(notes.c.title.asc()))
  const list = useQuery(() => term ? rows?.where(notes.search(term)) : rows)
  const summary = useRequest(() => home?.request(overview))
</script>

<select bind:value={book} aria-label="Notebook">
  <option value="home">Home</option>
  <option value="work">Work</option>
  <option value="">Close notebook</option>
</select>
<form onsubmit={e => save(e, home)}>
  <input aria-label="Note title" placeholder="Write a note" disabled={!home} required />
  <button disabled={!home}>Add</button>
</form>
<input type="search" aria-label="Search notes" placeholder="Search title or draft" bind:value={term} disabled={!home} />
<output>{summary.current.state === 'ready' ? summary.current.value : summary.current.state}</output>
<ul data-status={list.status}>
  {#each list.data as note (note.id)}
    <li>
      <button onclick={() => visit(home, note.id)}>{note.title} <span>{note.views}</span></button>
    </li>
  {/each}
</ul>
