import { and, eq } from 'drizzle-orm'
import { workspace } from './current.ts'
import { db } from './db.ts'
import { blocks, messages, reactions } from './schema.ts'
import { me } from './session.ts'

// Ordinary writes, as with tasks. Nothing of Mofu's is called.

export async function send(channelId: string, body: string) {
  if (!me) return
  await db.insert(messages).values({ id: crypto.randomUUID(), workspace, channelId, author: me, body })
}

export async function react(messageId: string, emoji: string) {
  if (!me) return
  // The key is the message, the person and the emoji: the same reaction made on two devices is one row.
  await db.insert(reactions).values({ workspace, messageId, userId: me, emoji }).onConflictDoNothing()
}

export async function unreact(messageId: string, emoji: string) {
  if (!me) return
  await db
    .delete(reactions)
    .where(and(eq(reactions.messageId, messageId), eq(reactions.userId, me), eq(reactions.emoji, emoji)))
}

export async function block(userId: string) {
  if (!me) return
  await db.insert(blocks).values({ workspace, blocker: me, blocked: userId }).onConflictDoNothing()
}
