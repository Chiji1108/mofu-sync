<script setup lang="ts">
import { useQuery } from '@mofu-sync/vue'
import { add, tasks, toggle } from './tasks.ts'

const { data, status } = useQuery(tasks)
</script>

<template>
  <form @submit="add">
    <input type="text" aria-label="New task" placeholder="Add a task" required />
    <button>Add</button>
  </form>
  <ul>
    <li v-for="task in data" :key="task.id">
      <label>
        <input type="checkbox" :checked="task.done" @change="toggle(task)" />
        <span>{{ task.title }}</span>
      </label>
    </li>
  </ul>
  <output>{{ status === 'ready' ? data.filter(t => !t.done).length + ' remaining' : 'Loading…' }}</output>
</template>
