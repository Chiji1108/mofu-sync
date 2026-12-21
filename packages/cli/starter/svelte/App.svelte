<script lang="ts">
  import { useQuery } from '@mofu-sync/svelte'
  import { add, tasks, toggle } from './tasks.ts'

  const list = useQuery(tasks)
</script>

<form onsubmit={add}>
  <input type="text" aria-label="New task" placeholder="Add a task" required />
  <button>Add</button>
</form>
<ul>
  {#each list.data as task (task.id)}
    <li>
      <label>
        <input type="checkbox" checked={task.done} onchange={() => toggle(task)} />
        <span>{task.title}</span>
      </label>
    </li>
  {/each}
</ul>
<output>{list.status === 'ready' ? list.data.filter(t => !t.done).length + ' remaining' : 'Loading…'}</output>
