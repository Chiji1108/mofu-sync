/** @jsxImportSource @solidjs/web */
import { render } from '@solidjs/web'
import type { Database } from '../notebook.ts'
import { Notes } from './Notes.tsx'

export function mount(target: HTMLElement, db: Database) {
  return render(() => <Notes db={db} />, target)
}
