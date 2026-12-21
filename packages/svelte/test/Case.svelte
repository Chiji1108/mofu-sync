<script lang="ts">
  import { useActor, useLive, usePartition } from '../src/index.svelte.ts'

  const { actor, count }: Pick<import('../../client/test/shown.ts').World, 'actor' | 'count'> = $props()
  const workspace = useActor(() => actor)
  const messages = usePartition(() => actor.partition('messages', 'general'))
  const { loadNewest } = messages
  const n = useLive(() => count)
</script>

<p id="shown">{workspace.connection} {workspace.status} {messages.status} {messages.ranges.length} {messages.hasOlder} {n.current}</p>
<button onclick={() => loadNewest()}>Load</button>
