import { eq } from 'drizzle-orm'
import { useEffect, useMemo, useState } from 'react'
import { useReactiveQuery } from 'sqlocal/react'
import { client, db } from './db.ts'
import { react, send } from './messages.ts'
import { messages, reactions } from './schema.ts'
import { workspace } from './workspace.ts'

export function Channel({ id }: { id: string }) {
  const channel = useMemo(() => workspace.partition('messages', id), [id])
  const [fromTheFirst, setFromTheFirst] = useState(false)
  const [body, setBody] = useState('')

  // While the channel is on screen the device holds it: its newest page
  // now, and every new message from here on. Leaving lets it go.
  useEffect(() => {
    setFromTheFirst(false)
    void channel.want().then((held) => setFromTheFirst(held.fromTheFirst))
    return () => void channel.letGo()
  }, [channel])

  // Reading is the app's own: whatever of the channel is in the table.
  const { data: rows } = useReactiveQuery(client, db.select().from(messages).where(eq(messages.channelId, id)))
  const { data: marks } = useReactiveQuery(client, db.select().from(reactions))

  return (
    <section>
      {!fromTheFirst && (
        <button onClick={() => void channel.older().then((held) => setFromTheFirst(held.fromTheFirst))}>
          Older messages
        </button>
      )}
      <ul>
        {rows.map((message) => (
          <li key={message.id}>
            <b>{message.author}</b> {message.body}{' '}
            {marks.filter((mark) => mark.messageId === message.id).map((mark) => mark.emoji)}
            <button onClick={() => void react(message.id, '👍')}>👍</button>
          </li>
        ))}
      </ul>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (!body.trim()) return
          void send(id, body)
          setBody('')
        }}
      >
        <input value={body} onChange={(event) => setBody(event.target.value)} placeholder="A message" />
      </form>
    </section>
  )
}
