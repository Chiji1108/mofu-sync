<script lang="ts">
  import { useRequest } from '@mofu-sync/svelte'
  import { grid, tables, type Database } from './query.ts'

  let { db }: { db: Database } = $props()
  let index = $state(0)
  const result = useRequest(() => db.request(tables[index]!.read))
  const page = $derived(grid(result.current))
</script>

<form>
  <select aria-label="Table" bind:value={index}>
    {#each tables as t, i}<option value={i}>{t.name}</option>{/each}
  </select>
  <output>{page.info}</output>
</form>
<div class="grid">
  <table>
    <thead><tr>{#each page.columns as c}<th>{c}</th>{/each}</tr></thead>
    <tbody>
      {#each page.rows as row}
        <tr>{#each row as cell}<td>{cell}</td>{/each}</tr>
      {/each}
    </tbody>
  </table>
</div>
