<script setup lang="ts">
import { useRequest } from '@mofu-sync/vue'
import { computed, ref } from 'vue'
import { grid, tables, type Database } from './query.ts'

const props = defineProps<{ db: Database }>()
const index = ref(0)
const result = useRequest(() => props.db.request(tables[index.value]!.read))
const page = computed(() => grid(result.value))
</script>

<template>
  <form>
    <select aria-label="Table" v-model="index">
      <option v-for="(t, i) in tables" :key="t.name" :value="i">{{ t.name }}</option>
    </select>
    <output>{{ page.info }}</output>
  </form>
  <div class="grid">
    <table>
      <thead><tr><th v-for="c in page.columns" :key="c">{{ c }}</th></tr></thead>
      <tbody>
        <tr v-for="(row, i) in page.rows" :key="i">
          <td v-for="(cell, j) in row" :key="j">{{ cell }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
