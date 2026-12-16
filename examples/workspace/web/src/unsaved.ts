import type { OperationOutcome } from '@mofu-sync/client'
import { eq } from 'drizzle-orm'
import { db } from './db.ts'
import type * as schema from './schema.ts'
import { messages, unsaved } from './schema.ts'
import { me } from './session.ts'

type Unsaved = typeof unsaved.$inferSelect

const reasonOf = ({ outcome }: OperationOutcome<typeof schema>) => {
  switch (outcome.kind) {
    case 'rejected':
      return outcome.reason
    case 'gone':
      return 'the message was deleted'
    case 'removed':
      return 'it may not have arrived'
    case 'reset':
      return 'it was never sent'
  }
}

/**
 * Keep the words of a message, or of an edit, that the server did not take.
 * It may be told of one twice, so the copy has the message's own id: kept
 * twice, it is kept once.
 */
export async function keep(op: OperationOutcome<typeof schema>) {
  if (op.table !== 'messages' || !op.values) return false
  const id = String(op.key.id)
  const { channelId, body } = op.values as { channelId?: string; body: string }
  if (op.change === 'update') {
    // An edit of a message that never arrived is an edit of its copy.
    const copies = await db.update(unsaved).set({ body }).where(eq(unsaved.id, id)).returning()
    if (copies.length > 0) return true
    // Someone deleted the message, and there is nothing left to edit.
    if (op.outcome.kind === 'gone') return false
  }
  await db.insert(unsaved).values({ id, workspace: op.actor, channelId, body, reason: reasonOf(op) }).onConflictDoNothing()
  return true
}

/** Write it again, as the person has it now. The copy goes in the same transaction. */
export async function sendAgain(copy: Unsaved, body: string) {
  if (!me) return
  const { id, workspace, channelId } = copy
  await db.batch([
    channelId === null
      ? db.update(messages).set({ body }).where(eq(messages.id, id))
      : db.insert(messages).values({ id, workspace, channelId, author: me, body }),
    db.delete(unsaved).where(eq(unsaved.id, id)),
  ])
}

export async function drop(copy: Unsaved) {
  await db.delete(unsaved).where(eq(unsaved.id, copy.id))
}
