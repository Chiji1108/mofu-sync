import { eq } from 'drizzle-orm'
import * as Y from 'yjs'
import { tasks } from './schema.ts'
import { client, db } from './sync.ts'

// A task's notes are a Yjs document, kept whole in one column. An editor
// is bound to `doc.getText('notes')` in the way Yjs editors are.

export function openNotes(taskId: string) {
  const doc = new Y.Doc()

  // What is in the column goes into the document: when it is opened, and
  // whenever someone else's edit arrives. Applying the same state twice
  // changes nothing.
  const reading = client
    .reactiveQuery(db.select({ notes: tasks.notes }).from(tasks).where(eq(tasks.id, taskId)))
    .subscribe(([task]) => {
      if (task?.notes) Y.applyUpdate(doc, task.notes, 'arrived')
    })

  // The person's own edits go into the column: an ordinary write of the
  // whole document. Mofu sends only what the server does not have.
  let waiting: ReturnType<typeof setTimeout> | undefined
  let atLatest: ReturnType<typeof setTimeout> | undefined
  const save = async () => {
    clearTimeout(waiting)
    clearTimeout(atLatest)
    waiting = atLatest = undefined
    // Awaited: a Drizzle query runs only once it is.
    await db.update(tasks).set({ notes: Y.encodeStateAsUpdate(doc) }).where(eq(tasks.id, taskId))
  }
  doc.on('update', (_update: Uint8Array, origin: unknown) => {
    if (origin === 'arrived') return
    // Two seconds after typing stops, and at least every ten.
    clearTimeout(waiting)
    waiting = setTimeout(save, 2_000)
    atLatest ??= setTimeout(save, 10_000)
  })

  return {
    doc,
    // What is waiting to be saved is saved before the notes are closed.
    close: async () => {
      reading.unsubscribe()
      if (waiting) await save()
    },
  }
}
