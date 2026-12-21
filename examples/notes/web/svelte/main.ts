import { mount as render, unmount } from 'svelte'
import type { Database } from '../notebook.ts'
import Notes from './Notes.svelte'

export function mount(target: HTMLElement, db: Database) {
  const app = render(Notes, { target, props: { db } })
  return () => unmount(app)
}
