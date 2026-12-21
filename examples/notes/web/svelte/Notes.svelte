<script lang="ts">
  import { useQuery, useRequest } from '@mofu-sync/svelte'
  import { matchingNotes, overview, save, visit, type Database } from '../notebook.ts'

  const { db }: { db: Database } = $props()
  let book = $state('home')
  const home = $derived(book ? db.notebook(book) : null)
  let term = $state('')
  const list = useQuery(() => matchingNotes(home, term))
  const summary = useRequest(() => home?.request(overview))
</script>

<select bind:value={book} onchange={() => term = ''} aria-label="Notebook">
  <option value="home">Home</option>
  <option value="work">Work</option>
  <option value="">Close notebook</option>
</select>
{#key home}
  {#if home}
    <form onsubmit={e => save(e, home)}>
      <input aria-label="Note title" placeholder="Write a note" required />
      <button>Add</button>
      <p role="alert"></p>
    </form>
  {/if}
{/key}
<input type="search" aria-label="Search notes" placeholder="Search title or draft" bind:value={term} disabled={!home} />
<output>{summary.current.state === 'ready' ? summary.current.value : summary.current.state}</output>
<ul data-status={list.status}>
  {#each list.data as note (note.id)}
    <li>
      <button onclick={() => visit(home, note.id)}>{note.title} <span>{note.views}</span></button>
    </li>
  {/each}
</ul>
