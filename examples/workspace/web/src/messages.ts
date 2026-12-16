import { and, eq } from 'drizzle-orm'
import { db } from './db.ts'
import { blocks, messages, reactions, unsaved } from './schema.ts'
import { me } from './session.ts'

// Ordinary writes, as with tasks. Nothing of Mofu's is called.

export async function send(workspace: string, channelId: string, body: string) {
  await db.insert(messages).values({ id: crypto.randomUUID(), workspace, channelId, author: me, body })
}

export async function edit(id: string, body: string) {
  await db.update(messages).set({ body }).where(eq(messages.id, id))
}

/** Take a message back, from everyone. An edit of it that was refused is dropped too, with its words. */
export async function unsend(id: string) {
  await db.batch([db.delete(messages).where(eq(messages.id, id)), db.delete(unsaved).where(eq(unsaved.id, id))])
}

export async function react(workspace: string, messageId: string, emoji: string) {
  // The key is the message, the person and the emoji: the same reaction made on two devices is one row.
  await db.insert(reactions).values({ workspace, messageId, userId: me, emoji }).onConflictDoNothing()
}

export async function unreact(workspace: string, messageId: string, emoji: string) {
  await db
    .delete(reactions)
    .where(and(eq(reactions.messageId, messageId), eq(reactions.userId, me), eq(reactions.emoji, emoji)))
}

export async function block(workspace: string, userId: string) {
  await db.insert(blocks).values({ workspace, blocker: me, blocked: userId }).onConflictDoNothing()
}
