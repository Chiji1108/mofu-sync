<script lang="ts">
  import { useActor, useLive, usePartition } from '../src/index.ts'

  const { actor, count }: { actor: any; count: any } = $props()
  const workspace = useActor(actor)
  const messages = usePartition(actor, 'messages' as never, 'general' as never)
  const n = useLive<number>(count)
</script>

<p id="shown">{workspace.connection} {workspace.status} {messages.status} {messages.ranges.length} {messages.hasOlder} {n.current}</p>
