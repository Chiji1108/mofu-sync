import { db } from './db.ts'
import { blocks, messages, reactions, unsaved } from './schema.ts'
import { me } from './session.ts'

export async function send(workspace: string, channelId: string, body: string) {
  await db.insert(messages, { id: crypto.randomUUID(), workspace, channelId, author: me, body })
}

export async function edit(id: string, body: string) {
  await db.from(messages).where({ id }).update({ body })
}

/** Take a message back, from everyone. An edit of it that was refused is dropped too, with its words. */
export async function unsend(id: string) {
  await db.transaction(async (tx) => {
    await tx.from(messages).where({ id }).delete()
    await tx.from(unsaved).where({ id }).delete()
  })
}

export async function react(workspace: string, messageId: string, emoji: string) {
  // The key is the message, the person and the emoji: the same reaction made on two devices is one row.
  await db.insert(reactions, { workspace, messageId, userId: me, emoji }, { onConflict: 'ignore' })
}

export async function unreact(workspace: string, messageId: string, emoji: string) {
  await db.from(reactions).where({ workspace, messageId, userId: me, emoji }).delete()
}

export async function block(workspace: string, userId: string) {
  await db.insert(blocks, { workspace, blocker: me, blocked: userId }, { onConflict: 'ignore' })
}
