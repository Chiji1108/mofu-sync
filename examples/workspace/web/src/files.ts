import { db } from './db.ts'
import { describe } from './media.ts'
import { say } from './notices.ts'
import { files, messages } from './schema.ts'
import { me } from './session.ts'
import type { Workspace } from './workspace.ts'

// A message with a file. The rows are written at once, as any rows are,
// and are with everyone in a moment. The bytes follow: until they are
// stored, this device alone has them, and the others see a file on its way.

// The largest the server takes (server/workspace.ts). It judges each row
// alone, so a file it refused would leave its message behind, empty.
const largest = 2 * 1024 ** 3

export async function sendFile(actor: Workspace, workspace: string, channelId: string, picked: File) {
  if (!me) return
  if (picked.size === 0 || picked.size > largest) return say('A file is sent up to 2 GB, and not empty')
  const { kind, media, poster } = await describe(picked)
  // Copied into this browser's store. Nothing waits for the server.
  const file = await actor.attachments.create(picked, { name: picked.name, type: picked.type, app: media })
  const small = poster && (await actor.attachments.create(poster, { type: poster.type }))
  const messageId = crypto.randomUUID()
  // The message and its file, as one transaction.
  await db.batch([
    db.insert(messages).values({ id: messageId, workspace, channelId, author: me, body: '' }),
    db.insert(files).values({ id: crypto.randomUUID(), workspace, messageId, kind, file, poster: small }),
  ])
}
