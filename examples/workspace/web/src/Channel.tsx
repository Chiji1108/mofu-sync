import type { HeldRange } from '@mofu-sync/client'
import { arrival, pending } from '@mofu-sync/drizzle'
import { eq, getTableColumns, sql } from 'drizzle-orm'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { useReactiveQuery } from 'sqlocal/react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { client, db } from './db.ts'
import { useDrafts } from './drafts.ts'
import { FileOf } from './FileOf.tsx'
import { sendFile } from './files.ts'
import { edit, react, send, unreact, unsend } from './messages.ts'
import { say } from './notices.ts'
import { here, typingIn } from './presence.ts'
import { markRead, openAt, openChannel } from './reading.ts'
import { files, messages, reactions, unsaved } from './schema.ts'
import { Sending } from './Sending.tsx'
import { me } from './session.ts'
import { Unsaved } from './Unsaved.tsx'
import { Words } from './Words.tsx'
import { useStatus, useWorkspace } from './workspace.ts'

const intoView = (line: HTMLLIElement | null) => line?.scrollIntoView({ block: 'center' })

export function Channel({ id, at }: { id: string; at?: number }) {
  const { name, actor } = useWorkspace()
  const channel = useMemo(() => actor.partition('messages', id), [actor, id])
  const [held, setHeld] = useState<HeldRange[]>([])
  const [start, setStart] = useState<string | null>()
  const [changing, setChanging] = useState<string>()
  const status = useStatus(actor)
  const body = useDrafts((s) => s.drafts[id] ?? '')
  const write = useDrafts((s) => s.write)
  const [typing, setTyping] = useState<string[]>([])

  // While the channel is on screen the device holds it: its newest page
  // now, and every new message from here on. Leaving lets it go.
  useEffect(() => {
    void channel.want()
    return () => void channel.letGo()
  }, [channel])

  // The stretches of the channel this device has, the oldest first.
  useEffect(() => channel.ranges(setHeld), [channel])

  // The message the channel is opened at: the one that was searched for, or where
  // the new messages begin, as it was then. It does not move as they are read.
  useEffect(() => {
    let open = true
    void (at === undefined ? openChannel(channel, id) : openAt(channel, id, at)).then((found) => open && setStart(found))
    // Left before it had come, it says nothing of where reading stopped.
    return () => {
      open = false
      setStart(undefined)
    }
  }, [channel, id, at])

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
    db
      .select({ ...getTableColumns(messages), arrival: arrived.as('arrival'), pending: pending(messages, messages.workspace).as('pending') })
      .from(messages)
      .where(eq(messages.channelId, id))
      .orderBy(sql`${arrived} nulls last`),
  )
  const { data: marks } = useReactiveQuery(client, db.select().from(reactions))
  const liked = new Set(marks.filter((mark) => mark.userId === me && mark.emoji === '👍').map((mark) => mark.messageId))
  const { data: sent } = useReactiveQuery(client, db.select().from(files))
  const { data: copies } = useReactiveQuery(client, db.select().from(unsaved))

  // What has been on the screen is read, and the end of the list is the last
  // of it. The browser says nothing of a tab that is not being looked at.
  const end = useRef<HTMLLIElement>(null)
  const last = rows.findLast((message) => message.arrival !== null)?.arrival
  // Nothing is read before the channel is shown from where it is opened at.
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (start === null || rows.some((message) => message.id === start)) setShown(true)
  }, [start, rows])
  useEffect(() => {
    if (!last || !shown) return
    const looking = new IntersectionObserver(([it]) => {
      if (it?.isIntersecting) void markRead(name, id, last)
    })
    looking.observe(end.current!)
    return () => looking.disconnect()
  }, [name, id, last, shown])

  // After which message something is missing: the last of each stretch but the newest.
  const gaps = new Map(
    held.flatMap((range) => {
      const { through } = range
      const before = through !== null && rows.findLast((message) => message.arrival !== null && message.arrival <= through)
      return before ? [[before.id, range] as const] : []
    }),
  )

  return (
    <section className="flex flex-col gap-3 text-sm">
      {held[0] && held[0].after > 0 && (
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          onClick={() => void channel.older(held[0])}
        >
          Older messages
        </Button>
      )}
      {/* Turned over, a list stays at its end as it grows. */}
      <div className="flex max-h-[60vh] flex-col-reverse overflow-y-auto">
        <ul className="flex flex-col gap-1">
          {rows.map((message) => (
            <Fragment key={message.id}>
              {message.id === start && at === undefined && (
                <li ref={intoView} role="separator" className="border-b border-destructive text-xs text-destructive">
                  New
                </li>
              )}
              <li
                id={message.id}
                ref={message.id === start && at !== undefined ? intoView : undefined}
                className={message.id === start && at !== undefined ? 'bg-accent' : undefined}
              >
                <b>{message.author}</b>{' '}
                {changing === message.id ? (
                  <Words
                    body={message.body}
                    label="Save"
                    onDone={(body) => {
                      void edit(message.id, body)
                      setChanging(undefined)
                    }}
                  />
                ) : (
                  message.body
                )}{' '}
                {sent.filter((file) => file.messageId === message.id).map((file) => (
                  <FileOf key={file.id} row={file} />
                ))}
                {marks.filter((mark) => mark.messageId === message.id).map((mark) => mark.emoji)}
                <Button variant="ghost" size="sm" onClick={() => void (liked.has(message.id) ? unreact : react)(name, message.id, '👍')}>
                  {liked.has(message.id) ? 'Take 👍 back' : '👍'}
                </Button>
                {message.author === me && (
                  <>
                    <Button variant="ghost" size="sm" onClick={() => setChanging(message.id)}>
                      Edit
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => void unsend(message.id)}>
                      Unsend
                    </Button>
                  </>
                )}
                <Sending pending={message.pending} arrival={message.arrival} status={status} />
                {copies.filter((copy) => copy.id === message.id && copy.channelId === null).map((copy) => (
                  <Unsaved key={copy.id} copy={copy} />
                ))}
              </li>
              {gaps.has(message.id) && (
                <li>
                  <Button variant="outline" size="sm" onClick={() => void channel.newer(gaps.get(message.id)!)}>
                    Messages are missing here
                  </Button>
                </li>
              )}
            </Fragment>
          ))}
          {/* What was not sent is after everything. One that is in the table did arrive. */}
          {copies
            .filter((copy) => copy.channelId === id && !rows.some((message) => message.id === copy.id))
            .map((copy) => (
              <li key={copy.id}>
                <Unsaved copy={copy} />
              </li>
            ))}
          <li ref={end} />
        </ul>
      </div>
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
