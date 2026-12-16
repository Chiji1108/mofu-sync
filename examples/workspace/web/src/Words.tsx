import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

/** The words of a message, to be changed. */
export function Words({ body, label, onDone }: { body: string; label: string; onDone(body: string): void }) {
  const [words, setWords] = useState(body)
  return (
    <form
      className="flex gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        if (words.trim()) onDone(words)
      }}
    >
      <Input value={words} onChange={(event) => setWords(event.target.value)} aria-label="The message" />
      <Button type="submit" size="sm">
        {label}
      </Button>
    </form>
  )
}
