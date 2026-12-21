import { arrival } from '@mofu-sync/orm'
import { UnavailableError, type Partition } from '@mofu-sync/client'
import { useQuery } from '@mofu-sync/react'
import { db } from './db.ts'
import { say } from './notices.ts'
import { messages, reads, unreads } from './schema.ts'
import { me } from './session.ts'

/** Everything up to this message has been read. An ordinary write, which never moves the mark back. */
export async function markRead(workspace: string, channelId: string, readTo: number) {
  await db.sql(
    'INSERT INTO reads(workspace,channelId,userId,readTo) VALUES(?,?,?,?) ON CONFLICT(channelId,userId) DO UPDATE SET readTo=max(readTo,excluded.readTo)',
    [workspace, channelId, me, readTo],
  )
}

/** For a load: where Mofu has stopped trying, the screen says so already (SyncStatus.tsx), and there is nothing to add. */
export function unlessStopped(error: unknown) {
  if (!(error instanceof UnavailableError)) throw error
}

/**
 * Bring a channel around one message. What comes back is the message, or null where it is not there any more.
 */
export async function openAt(channel: Partition, channelId: string, at: number, signal: AbortSignal) {
  const find = () => db.from(messages).where({ channelId }).where(arrival(messages).eq(at)).select({ id: messages.c.id }).all()
  // With it here already there is nothing to wait for, which with no network would be long.
  let [found] = await find()
  if (!found) {
    await channel.loadAround(at, { signal })
    ;[found] = await find()
  }
  if (!found) say('That message is not there any more')
  return found?.id ?? null
}

/**
 * Bring a channel from where the person stopped reading, and its newest page.
 * What comes back is the first message they have not read, if there is one.
 */
export async function openChannel(channel: Partition, channelId: string, signal: AbortSignal) {
  // A page is asked for once this device has caught up, so by then it has the
  // mark another device made.
  await channel.loadNewest({ signal })
  const mark = await db.from(reads).where({ channelId, userId: me }).first()
  if (!mark) return null
  await channel.loadAround(mark.readTo, { signal })
  const first = await db
    .from(messages)
    .where({ channelId })
    .where(arrival(messages).gt(mark.readTo))
    .where(messages.c.author.ne(me))
    .orderBy(arrival(messages).asc())
    .first()
  return first?.id ?? null
}

/** How many messages of each channel are unread. The server counts, and keeps the count as a row this device is sent. */
export function useUnread(workspace: string) {
  const { data } = useQuery(() => db.from(unreads).where({ workspace }), [workspace])
  return Object.fromEntries((data ?? []).map((u) => [u.channelId, u.unread])) as Record<string, number>
}
