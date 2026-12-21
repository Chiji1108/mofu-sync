import { createRoot } from 'react-dom/client'
import { SQLocal } from 'sqlocal'
import { sqlocal } from '@mofu-sync/sqlocal'
import { add } from '@mofu-sync/orm'
import { notes, open } from '../generated/mofu.ts'
import { NotesList } from './NotesList.tsx'

const output = document.querySelector('#out')!
const main = document.querySelector('main')!

async function expectRows(...expected: string[]) {
  const end = Date.now() + 10_000
  for (;;) {
    const rows = Array.from(main.querySelectorAll('li'), (li) => li.textContent)
    if (JSON.stringify(rows) === JSON.stringify(expected)) return
    if (Date.now() > end) throw new Error('Expected ' + expected + ', rendered ' + main.textContent)
    await new Promise(requestAnimationFrame)
  }
}

async function verify() {
  const file = new SQLocal({ databasePath: 'notes.sqlite', reactive: true })
  const database = sqlocal(file)
  const db = await open({ database })
  const home = db.notebook('home')
  const work = db.notebook('work')
  const root = createRoot(main)
  try {
    await home.insert(notes, { id: 'first', title: 'Coffee' })
    await work.insert(notes, { id: 'other', title: 'Tea' })
    root.render(<NotesList home={home} />)
    await expectRows('Coffee · 0')
    await home
      .from(notes)
      .where({ id: 'first' })
      .update({ views: add(2) })
    await expectRows('Coffee · 2')
    await db.sql('INSERT INTO notes(id, title, notebook) VALUES (?, ?, ?)', ['extra', 'Apple', home.id])
    await expectRows('Apple · 0', 'Coffee · 2')
    root.render(<NotesList home={work} />)
    await expectRows('Tea · 0')
  } finally {
    root.unmount()
    db.close()
    await database.close()
  }
}

verify().then(
  () => (output.textContent = 'all passed'),
  (error) => (output.textContent = String(error) + ' failed'),
)
