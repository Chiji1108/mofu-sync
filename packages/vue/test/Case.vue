<script setup lang="ts">
import type { World } from '../../client/test/shown.ts'
import { useActor, useLive, usePartition } from '../src/index.ts'

const props = defineProps<{ actor: World['actor']; count: World['count'] }>()
const { status, connection } = useActor(() => props.actor)
const messages = usePartition(() => props.actor.partition('messages', 'general'))
const count = useLive(() => props.count)
</script>

<template>
  <p id="shown">{{ connection }} {{ status }} {{ messages.status.value }} {{ messages.ranges.value.length }} {{ messages.hasOlder.value }} {{ count }}</p>
  <button @click="messages.loadNewest()">Load</button>
</template>
