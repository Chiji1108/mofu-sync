import { createApp } from 'vue'
import type { Database } from '../notebook.ts'
import Notes from './Notes.vue'

export function mount(target: HTMLElement, db: Database) {
  const app = createApp(Notes, { db })
  app.mount(target)
  return () => app.unmount()
}
