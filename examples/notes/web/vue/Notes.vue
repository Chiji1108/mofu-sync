<script setup lang="ts">
import { useQuery, useRequest } from '@mofu-sync/vue'
import { computed, ref } from 'vue'
import { notes } from '../../generated/mofu.ts'
import { overview, save, visit, type Database } from '../notebook.ts'

const props = defineProps<{ db: Database }>()
const book = ref('home')
const home = computed(() => book.value ? props.db.notebook(book.value) : null)
const term = ref('')
const rows = computed(() => home.value?.from(notes).orderBy(notes.c.title.asc()))
const { data, status } = useQuery(() => term.value ? rows.value?.where(notes.search(term.value)) : rows.value)
const summary = useRequest(() => home.value?.request(overview))
</script>

<template>
  <select v-model="book" aria-label="Notebook">
    <option value="home">Home</option>
    <option value="work">Work</option>
    <option value="">Close notebook</option>
  </select>
  <form @submit="save($event, home)">
    <input aria-label="Note title" placeholder="Write a note" :disabled="!home" required />
    <button :disabled="!home">Add</button>
  </form>
  <input type="search" aria-label="Search notes" placeholder="Search title or draft" v-model="term" :disabled="!home" />
  <output>{{ summary.state === 'ready' ? summary.value : summary.state }}</output>
  <ul :data-status="status">
    <li v-for="note in data" :key="note.id">
      <button @click="visit(home, note.id)">{{ note.title }} <span>{{ note.views }}</span></button>
    </li>
  </ul>
</template>
