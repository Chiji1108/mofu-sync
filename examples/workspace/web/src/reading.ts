import { arrival, pending } from '@mofu-sync/drizzle'
import { and, eq, gt, ne, not, sql } from 'drizzle-orm'
import { useEffect, useState } from 'react'
import { useReactiveQuery } from 'sqlocal/react'
import { client, db } from './db.ts'
import { say } from './notices.ts'
import { messages, reads } from './schema.ts'
import { me } from './session.ts'
import { idOf, type Workspace } from './workspace.ts'

/** Everything up to this message has been read. An ordinary write, which never moves the mark back. */
export async function markRead(workspace: string, channelId: string, readTo: number) {
  await db
    .insert(reads)
    .values({ workspace, channelId, userId: me, readTo })
    .onConflictDoUpdate({ target: [reads.channelId, reads.userId], set: { readTo: sql`max(${reads.readTo}, excluded.readTo)` } })
}

/**
 * Hold a channel around one message, with its newest page. What comes back is the message, or null where it
 * is not there any more.
 */
export async function openAt(channel: ReturnType<Workspace['partition']>, channelId: string, at: number) {
  const find = () =>
    db.select({ id: messages.id }).from(messages).where(and(eq(messages.channelId, channelId), eq(arrival(messages, messages.workspace), at)))
  // With it here already there is nothing to wait for, which with no network would be long.
  let [found] = await find()
  if (!found) {
    await channel.around(at)
    ;[found] = await find()
  }
  if (!found) say('That message is not there any more')
  return found?.id ?? null
}

/**
 * Hold a channel from where the person stopped reading, and its newest page.
 * What comes back is the first message they have not read, if there is one.
 */
export async function openChannel(channel: ReturnType<Workspace['partition']>, channelId: string) {
  // A page is asked for once this device has caught up, so by then it has the
  // mark another device made.
  await channel.want()
  const [mark] = await db.select().from(reads).where(and(eq(reads.channelId, channelId), eq(reads.userId, me)))
  // Someone who has never been here begins at the newest.
  if (!mark) return null
  await channel.around(mark.readTo)
  const arrived = arrival(messages, messages.workspace)
  const [first] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.channelId, channelId), gt(arrived, mark.readTo), ne(messages.author, me)))
    .orderBy(arrived)
    .limit(1)
  return first?.id ?? null
}

/** How many messages of each channel are unread. The server counts: this device holds few of them. */
export function useUnread(workspace: string) {
  const [unread, setUnread] = useState<Record<string, number>>({})
  // The marks the server has, whichever device moved them. One it has not answered would be counted as it was.
  const { data: marks } = useReactiveQuery(
    client,
    db
      .select({ channelId: reads.channelId, readTo: reads.readTo })
      .from(reads)
      .where(and(eq(reads.workspace, workspace), not(pending(reads, reads.workspace)))),
  )
  const moved = JSON.stringify(marks)
  useEffect(() => {
    const ask = async () => {
      const response = await fetch(`https://workspace.example/workspaces/${idOf(workspace)}/unread`)
      if (response.ok) setUnread(await response.json())
    }
    // With no network, what was last heard stays.
    const look = () => void ask().catch(() => {})
    look()
    window.addEventListener('focus', look)
    return () => window.removeEventListener('focus', look)
  }, [workspace, moved])
  return unread
}
