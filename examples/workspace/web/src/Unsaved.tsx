import { useState } from 'react'
import { Button } from '@/components/ui/button'
import type { unsaved } from './schema.ts'
import { drop, sendAgain } from './unsaved.ts'
import { Words } from './Words.tsx'

/** What the server did not take, and why: to be sent again as it is, or changed first, or dropped. */
export function Unsaved({ copy }: { copy: typeof unsaved.$inferSelect }) {
  const [changing, setChanging] = useState(false)
  return (
    <div role="alert" className="flex flex-col gap-1 rounded-lg border border-destructive p-2">
      <p className="text-destructive">
        {copy.channelId ? 'Not sent' : 'The edit was not saved'}: {copy.reason}
      </p>
      {changing ? (
        <Words body={copy.body} label="Send" onDone={(body) => void sendAgain(copy, body)} />
      ) : (
        <>
          <p className="line-clamp-3 break-words">{copy.body}</p>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => void sendAgain(copy, copy.body)}>
              Try again
            </Button>
            <Button variant="outline" size="sm" onClick={() => setChanging(true)}>
              Change
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void drop(copy)}>
              Drop
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
