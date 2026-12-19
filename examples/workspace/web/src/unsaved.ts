import type { FailedChange } from '@mofu-sync/client'
import type { Transaction } from '@mofu-sync/sqlocal'
import { eq } from 'drizzle-orm'
import { db } from './db.ts'
import type * as schema from './schema.ts'
import { messages, unsaved } from './schema.ts'
import { me } from './session.ts'

type Unsaved = typeof unsaved.$inferSelect

const reasonOf = ({ failure }: FailedChange<typeof schema>) => {
  switch (failure.kind) {
    case 'rejected':
      return failure.reason
    case 'rowDeleted':
      return 'the message was deleted'
    case 'unknown':
      return 'it may not have arrived'
    case 'notSent':
      return 'it was never sent'
  }
}

/**
 * Keep the words of a message, or of an edit, that the server did not take.
 * It is written through `tx`, the transaction in which the failed change is
 * forgotten: the copy is made once, however the app is closed.
 */
export async function keep(op: FailedChange<typeof schema>, tx: Transaction) {
  if (op.table !== 'messages' || !op.values?.body) return false
  const id = op.key.id!
  const { channelId, body } = op.values
  if (op.change === 'update') {
    // An edit of a message that never arrived is an edit of its copy.
    const copies = await tx.query(db.update(unsaved).set({ body }).where(eq(unsaved.id, id)).returning())
    if (copies.length > 0) return true
    // Someone deleted the message, and there is nothing left to edit.
    if (op.failure.kind === 'rowDeleted') return false
  }
  await tx.query(db.insert(unsaved).values({ id, workspace: op.actor.id, channelId, body, reason: reasonOf(op) }))
  return true
}

/** Write it again, as the person has it now. The copy goes in the same transaction. */
export async function sendAgain(copy: Unsaved, body: string) {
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
