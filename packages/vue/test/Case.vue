<script setup lang="ts">
import { useActor, useLive, usePartition } from '../src/index.ts'

const props = defineProps<{ actor: any; count: any }>()
const { status, connection } = useActor(props.actor)
const messages = usePartition(props.actor, 'messages' as never, 'general' as never)
const count = useLive<number>(props.count)
</script>

<template>
  <p id="shown">{{ connection }} {{ status }} {{ messages.status.value }} {{ messages.ranges.value.length }} {{ messages.hasOlder.value }} {{ count }}</p>
</template>
