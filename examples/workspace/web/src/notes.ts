import { RichText } from '@mofu-sync/rich-text'
import { db } from './db.ts'
import { tasks } from './schema.ts'
import { say } from './notices.ts'

// Keep the user's selection against the version they saw. Merge concurrent
// inserts in the same SQLite transaction that writes the result.
export function openNotes(taskId: string, show: (text: string) => void = () => {}) {
  const query = db.from(tasks).where({ id: taskId })
  const updates = query.select({ notes: tasks.c.notes }).watch()
  let draft = new RichText()
  let saved = Promise.resolve()
  const unsubscribe = updates.subscribe(() => {
    const next = updates.current
    if (next.state === 'error') {
      say(String(next.error))
      return
    }
    if (next.state !== 'ready' || !next.value[0]) return
    draft = draft.merge(next.value[0].notes)
    show(draft.text)
  })
  function change(value: string) {
    const before = Array.from(draft.text),
      after = Array.from(value)
    let at = 0,
      end = 0
    while (at < Math.min(before.length, after.length) && before[at] === after[at]) at++
    while (at + end < Math.min(before.length, after.length) && before.at(-end - 1) === after.at(-end - 1)) end++
    const edit = draft.delete(at, before.length - at - end).insert(at, after.slice(at, after.length - end).join(''))
    draft = edit
    show(edit.text)
    saved = db.transaction(async (tx) => {
      const note = tx.from(tasks).where({ id: taskId })
      const row = await note.first()
      if (row) await note.update({ notes: row.notes.merge(edit) })
    })
    void saved.catch((error) => say(String(error)))
  }
  return {
    get text() {
      return draft.text
    },
    change,
    close: () => {
      unsubscribe()
      return saved
    },
  }
}
