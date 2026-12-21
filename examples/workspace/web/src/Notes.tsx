import { useEffect, useRef, useState } from 'react'
import { openNotes } from './notes.ts'

export function Notes({ taskId }: { taskId: string }) {
  const [words, setWords] = useState('')
  const text = useRef<ReturnType<typeof openNotes> | null>(null)
  useEffect(() => {
    const notes = openNotes(taskId, setWords)
    text.current = notes
    return () => {
      void notes.close()
    }
  }, [taskId])
  return (
    <textarea
      className="min-h-20 w-full rounded-lg border border-input bg-transparent px-2.5 py-1 text-sm"
      aria-label="Notes"
      placeholder="Notes"
      value={words}
      onChange={(event) => text.current?.change(event.target.value)}
    />
  )
}
