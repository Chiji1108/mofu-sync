import { arrival } from '@mofu-sync/drizzle'
import { eq, sql } from 'drizzle-orm'
import { messages } from './schema.ts'
import { client, db } from './db.ts'
import { sync } from './sync.ts'

export async function openChannel(show: (rows: (typeof messages.$inferSelect)[]) => void) {
  // Hold a workspace: its tasks arrive whole, its messages by the channel.
  const workspace = sync.actor('workspaces/design-team')
  await workspace.connect()
  const channel = workspace.partition('messages', 'development')

  // The newest page now, and every new message from here on.
  await channel.want()

  // The person scrolls up.
  const held = await channel.older()
  if (held.fromTheFirst) {
    // Nothing older to ask for: the app shows the start of the channel.
  }

  // Reading is the app's own, through SQLocal: the query runs again when
  // a message arrives, or is written in this tab or another. In the order the
  // messages reached the server, and last what it has not confirmed.
  const arrived = arrival(messages, messages.workspace)
  client
    .reactiveQuery(
      db.select().from(messages)
        .where(eq(messages.channelId, 'development'))
        .orderBy(sql`${arrived} nulls last`),
    )
    .subscribe(show)

  // A search of the app's own server gave a key: bring that message in.
  await workspace.fetch('messages', [{ id: 'm-8d2f' }])

  // The person leaves the channel.
  await channel.letGo()
}

export async function send(body: string) {
  // An ordinary write. A trigger records it in the same transaction, and
  // Mofu sends it when it can. Nothing of Mofu's is called.
  await db.insert(messages).values({
    id: crypto.randomUUID(),
    workspace: 'workspaces/design-team',
    channelId: 'development',
    author: 'alice',
    body,
  })
}
