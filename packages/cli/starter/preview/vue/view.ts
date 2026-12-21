import { createApp } from 'vue'
import App from './App.vue'
import type { Database } from './query.ts'

export function show(target: HTMLElement, db: Database) {
  const app = createApp(App, { db })
  app.mount(target)
  return () => app.unmount()
}
