import { useEffect, useRef, useState } from 'react'
import type * as Y from 'yjs'
import { openNotes } from './notes.ts'

// A task's notes, in a box that several people can type in at once. What is typed is said to the document as the letters
// taken out and put in, and not as the whole: that is what lets two edits of one text both stay.
export function Notes({ taskId }: { taskId: string }) {
  const [words, setWords] = useState('')
  const text = useRef<Y.Text>(null)

  useEffect(() => {
    const notes = openNotes(taskId)
    const shared = notes.doc.getText('notes')
    text.current = shared
    const show = () => setWords(shared.toString())
    shared.observe(show)
    show()
    return () => {
      shared.unobserve(show)
      void notes.close()
    }
  }, [taskId])

  return (
    <textarea
      className="min-h-20 w-full rounded-lg border border-input bg-transparent px-2.5 py-1 text-sm"
      aria-label="Notes"
      placeholder="Notes"
      value={words}
      onChange={({ target: { value } }) => {
        const shared = text.current!
        const was = shared.toString()
        // What both have at the start and at the end stays as it is.
        let start = 0
        while (start < was.length && start < value.length && was[start] === value[start]) start++
        let end = 0
        while (end < was.length - start && end < value.length - start && was[was.length - 1 - end] === value[value.length - 1 - end]) end++
        shared.doc!.transact(() => {
          shared.delete(start, was.length - start - end)
          shared.insert(start, value.slice(start, value.length - end))
        })
      }}
    />
  )
}
