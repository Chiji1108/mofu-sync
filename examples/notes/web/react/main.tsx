import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import type { Database } from '../notebook.ts'
import { Notes } from './Notes.tsx'

export function mount(target: HTMLElement, db: Database) {
  const root = createRoot(target)
  root.render(<StrictMode><Notes db={db} /></StrictMode>)
  return () => root.unmount()
}
