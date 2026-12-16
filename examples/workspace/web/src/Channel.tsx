import { arrival } from '@mofu-sync/drizzle'
import { eq, sql } from 'drizzle-orm'
import { useEffect, useMemo, useState } from 'react'
import { useReactiveQuery } from 'sqlocal/react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { client, db } from './db.ts'
import { useDrafts } from './drafts.ts'
import { FileOf } from './FileOf.tsx'
import { sendFile } from './files.ts'
import { react, send } from './messages.ts'
import { say } from './notices.ts'
import { here, typingIn } from './presence.ts'
import { files, messages, reactions } from './schema.ts'
import { useWorkspace } from './workspace.ts'

export function Channel({ id }: { id: string }) {
  const { name, actor } = useWorkspace()
  const channel = useMemo(() => actor.partition('messages', id), [actor, id])
  const [fromTheFirst, setFromTheFirst] = useState(false)
  const body = useDrafts((s) => s.drafts[id] ?? '')
  const write = useDrafts((s) => s.write)
  const [typing, setTyping] = useState<string[]>([])

  // While the channel is on screen the device holds it: its newest page
  // now, and every new message from here on. Leaving lets it go.
  useEffect(() => {
    setFromTheFirst(false)
    void channel.want().then((held) => setFromTheFirst(held?.after === 0))
    return () => void channel.letGo()
  }, [channel])

  // Where this tab is, and who is typing here. Neither is stored.
  useEffect(() => {
    here(actor, id)
    const stop = typingIn(actor, id, setTyping)
    return () => {
      stop()
      here(actor, null)
    }
  }, [actor, id])

  // Reading is the app's own: whatever of the channel is in the table, in the
  // order it reached the server, and last what the server has not confirmed.
  const arrived = arrival(messages, messages.workspace)
  const { data: rows } = useReactiveQuery(
    client,
    db.select().from(messages).where(eq(messages.channelId, id)).orderBy(sql`${arrived} nulls last`),
  )
  const { data: marks } = useReactiveQuery(client, db.select().from(reactions))
  const { data: sent } = useReactiveQuery(client, db.select().from(files))

  return (
    <section className="flex flex-col gap-3 text-sm">
      {!fromTheFirst && (
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          onClick={() => void channel.older().then((held) => setFromTheFirst(held?.after === 0))}
        >
          Older messages
        </Button>
      )}
      <ul className="flex flex-col gap-1">
        {rows.map((message) => (
          <li key={message.id}>
            <b>{message.author}</b> {message.body}{' '}
            {sent.filter((file) => file.messageId === message.id).map((file) => (
              <FileOf key={file.id} row={file} />
            ))}
            {marks.filter((mark) => mark.messageId === message.id).map((mark) => mark.emoji)}
            <Button variant="ghost" size="sm" onClick={() => void react(name, message.id, '👍')}>
              👍
            </Button>
          </li>
        ))}
      </ul>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (!body.trim()) return
          void send(name, id, body)
          write(id, '')
          here(actor, id)
        }}
      >
        <Input
          value={body}
          onChange={(event) => {
            write(id, event.target.value)
            here(actor, id, event.target.value !== '')
          }}
          placeholder="A message"
        />
        {typing.length > 0 && <p className="text-muted-foreground">{typing.join(', ')} typing…</p>}
        {/* A photo, a video, a recording, a document: sent as a message of its own. */}
        <Input
          type="file"
          onChange={(event) => {
            const picked = event.target.files?.[0]
            if (picked) sendFile(actor, name, id, picked).catch(() => say('The file was not sent: this browser could not keep it'))
            event.target.value = ''
          }}
        />
      </form>
    </section>
  )
}
