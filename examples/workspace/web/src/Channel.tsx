import { arrival, isPending } from '@mofu-sync/orm'
import { useLive, usePartition } from '@mofu-sync/react'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@mofu-sync/react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { db } from './db.ts'
import { useDrafts } from './drafts.ts'
import { FileOf } from './FileOf.tsx'
import { sendFile } from './files.ts'
import { block, edit, react, send, unreact, unsend } from './messages.ts'
import { say } from './notices.ts'
import { presenceOf } from './presence.ts'
import { markRead, openAt, openChannel, unlessStopped } from './reading.ts'
import { files, messages, reactions, unsaved } from './schema.ts'
import { Sending } from './Sending.tsx'
import { me } from './session.ts'
import { Unsaved } from './Unsaved.tsx'
import { Words } from './Words.tsx'
import { useWorkspace } from './workspace.ts'

const nothing = { loading: 'Loading…', ready: 'No messages yet', unavailable: 'These messages are not on this device yet' }
const intoView = (line: HTMLLIElement | null) => line?.scrollIntoView({ block: 'center' })

export function Channel({ id, at }: { id: string; at?: number }) {
  const workspace = useWorkspace()
  // While the channel is on screen the device keeps its newest page, and every new message.
  const { status, ranges, hasOlder, loadOlder, loadNewer, partition: channel } = usePartition(workspace.partition(messages, id))
  const [start, setStart] = useState<string | null>()
  const [changing, setChanging] = useState<string>()
  const connection = useLive(workspace.connection)
  const body = useDrafts((s) => s.drafts[id] ?? '')
  const write = useDrafts((s) => s.write)
  const presence = useMemo(() => presenceOf(workspace), [workspace])
  const typing = useLive(presence.others)
    .filter((o) => o.value.channel === id && o.value.typing)
    .map((o) => o.identity)

  // The message the channel is opened at: the one that was searched for, or where
  // the new messages begin, as it was then. It does not move as they are read.
  useEffect(() => {
    const left = new AbortController()
    const { signal } = left
    void (at === undefined ? openChannel(channel, id, signal) : openAt(channel, id, at, signal)).then(
      (found) => signal.aborted || setStart(found),
      (error) => signal.aborted || unlessStopped(error),
    )
    return () => {
      left.abort()
      setStart(undefined)
    }
  }, [channel, id, at])

  // Where this tab is. It is not stored.
  useEffect(() => {
    presence.set({ channel: id, typing: false })
    return () => presence.set({ channel: null, typing: false })
  }, [presence, id])

  // Reading is the app's own: whatever of the channel is in the table, in the
  // order it reached the server, and last what the server has not confirmed.
  const { data: rows, status: read } = useQuery(
    () =>
      db
        .from(messages)
        .where({ channelId: id })
        .orderBy(arrival(messages).asc().nullsLast())
        .select({ ...messages.c, arrival: arrival(messages), pending: isPending(messages) }),
    [id],
  )
  const { data: marks } = useQuery(() => db.from(reactions), [])
  const liked = new Set(marks.filter((mark) => mark.userId === me && mark.emoji === '👍').map((mark) => mark.messageId))
  const { data: sent } = useQuery(() => db.from(files), [])
  const { data: copies } = useQuery(() => db.from(unsaved), [])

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
    let active = true
    const looking = new IntersectionObserver(([it]) => {
      if (active && it?.isIntersecting) void markRead(workspace.id, id, last)
    })
    looking.observe(end.current!)
    return () => {
      active = false
      looking.disconnect()
    }
  }, [workspace, id, last, shown])

  // After which message something is missing: the last of each stretch but the newest.
  const gaps = new Map(
    ranges.flatMap((range) => {
      const { through } = range
      const before = through !== null && rows.findLast((message) => message.arrival !== null && message.arrival <= through)
      return before ? [[before.id, range] as const] : []
    }),
  )

  return (
    <section className="flex flex-col gap-3 text-sm">
      {hasOlder && (
        <Button variant="outline" size="sm" className="self-start" onClick={() => void loadOlder().catch(unlessStopped)}>
          Older messages
        </Button>
      )}
      {/* What is here is shown, whatever else is so. Only where there is nothing is it said why. */}
      {read === 'ready' && rows.length === 0 && <p className="text-muted-foreground">{nothing[status]}</p>}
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
                {sent
                  .filter((file) => file.messageId === message.id)
                  .map((file) => (
                    <FileOf key={file.id} row={file} />
                  ))}
                {marks.filter((mark) => mark.messageId === message.id).map((mark) => mark.emoji)}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void (liked.has(message.id) ? unreact : react)(workspace.id, message.id, '👍')}
                >
                  {liked.has(message.id) ? 'Take 👍 back' : '👍'}
                </Button>
                {message.author !== me && (
                  <Button variant="ghost" size="sm" onClick={() => void block(workspace.id, message.author)}>
                    Block
                  </Button>
                )}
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
                <Sending pending={message.pending} arrival={message.arrival} connection={connection} />
                {copies
                  .filter((copy) => copy.id === message.id && copy.channelId === null)
                  .map((copy) => (
                    <Unsaved key={copy.id} copy={copy} />
                  ))}
              </li>
              {gaps.has(message.id) && (
                <li>
                  <Button variant="outline" size="sm" onClick={() => void loadNewer(gaps.get(message.id)!).catch(unlessStopped)}>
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
          void send(workspace.id, id, body)
          write(id, '')
          presence.set({ channel: id, typing: false })
        }}
      >
        <Input
          value={body}
          onChange={(event) => {
            write(id, event.target.value)
            presence.set({ channel: id, typing: event.target.value !== '' })
          }}
          placeholder="A message"
        />
        {typing.length > 0 && <p className="text-muted-foreground">{typing.join(', ')} typing…</p>}
        {/* A photo, a video, a recording, a document: sent as a message of its own. */}
        <Input
          type="file"
          onChange={(event) => {
            const picked = event.target.files?.[0]
            if (picked) sendFile(workspace, id, picked).catch(() => say('The file was not sent: this browser could not keep it'))
            event.target.value = ''
          }}
        />
      </form>
    </section>
  )
}
