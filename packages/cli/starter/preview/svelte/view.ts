import { mount, unmount } from 'svelte'
import App from './App.svelte'
import type { Database } from './query.ts'

export function show(target: HTMLElement, db: Database) {
  const app = mount(App, { target, props: { db } })
  return () => unmount(app)
}
