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

export async function sendFile(workspace: Workspace, channelId: string, picked: File) {
  if (picked.size === 0 || picked.size > largest) return say('A file is sent up to 2 GB, and not empty')
  const { kind, media, poster } = await describe(picked)
  // Copied into this browser's store. Nothing waits for the server.
  const file = await workspace.attachments.create(picked, { meta: media })
  const small = poster && (await workspace.attachments.create(poster))
  const messageId = crypto.randomUUID()
  // The message and its file, as one transaction.
  await db.transaction(async (tx) => {
    await tx.insert(messages, { id: messageId, workspace: workspace.id, channelId, author: me, body: '' })
    await tx.insert(files, { id: crypto.randomUUID(), workspace: workspace.id, messageId, kind, file, poster: small })
  })
}
