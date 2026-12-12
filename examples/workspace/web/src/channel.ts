import { eq } from 'drizzle-orm'
import { messages } from './schema.ts'
import { client, db, sync } from './sync.ts'

export async function openChannel(show: (rows: (typeof messages.$inferSelect)[]) => void) {
  // Hold a workspace: its tasks arrive whole, its messages by the channel.
  const workspace = await sync.open('workspaces/design-team')
  const channel = workspace.partition('messages', 'development')

  // The newest page now, and every new message from here on.
  await channel.want()

  // The person scrolls up.
  const held = await channel.older()
  if (held.fromTheFirst) {
    // Nothing older to ask for: the app shows the start of the channel.
  }

  // Reading is the app's own, through SQLocal: the query runs again when
  // a message arrives, or is written in this tab or another.
  client
    .reactiveQuery(db.select().from(messages).where(eq(messages.channelId, 'development')))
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

export function listen() {
  // A change that did not hold. The row is already as the server has it;
  // this is for telling the person.
  return sync.told((told) => {
    switch (told.why.kind) {
      case 'rejected':
        return console.warn(`${String(told.table)} was not saved: ${told.why.reason}`)
      case 'gone':
        return console.warn(`${String(told.table)} was deleted before your change arrived`)
      case 'removed':
        return console.warn(`a change to ${String(told.table)} may not have been saved`)
    }
  })
}

export async function warn() {
  // A browser may clear a site's storage, and what was not yet sent with
  // it. The app asks the browser to keep it, and says so if it will not.
  if (!(await sync.kept()) && !(await navigator.storage.persist())) {
    console.warn('Changes made offline may be lost if the browser clears this site')
  }
}
