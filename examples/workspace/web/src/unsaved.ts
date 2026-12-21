import type { FailedChange } from '@mofu-sync/client'
import type { Session } from '@mofu-sync/orm'
import { db } from './db.ts'
import type { tables } from './sync.gen.ts'
import { messages, unsaved } from './schema.ts'
import { me } from './session.ts'

type Unsaved = typeof unsaved.$inferSelect

const reasonOf = ({ failure }: FailedChange<typeof tables>) => {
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
export async function keep(op: FailedChange<typeof tables>, tx: Session) {
  if (op.table !== 'messages' || !op.values?.body) return false
  const id = op.key.id!
  const { channelId, body } = op.values
  if (op.change === 'update') {
    // An edit of a message that never arrived is an edit of its copy.
    const copies = tx.from(unsaved).where({ id })
    if (await copies.first()) {
      await copies.update({ body })
      return true
    }
    // Someone deleted the message, and there is nothing left to edit.
    if (op.failure.kind === 'rowDeleted') return false
  }
  await tx.insert(unsaved, { id, workspace: op.actor.id, channelId: channelId ?? null, body, reason: reasonOf(op) })
  return true
}

/** Write it again, as the person has it now. The copy goes in the same transaction. */
export async function sendAgain(copy: Unsaved, body: string) {
  const { id, workspace, channelId } = copy
  await db.transaction(async (tx) => {
    if (channelId === null) await tx.from(messages).where({ id }).update({ body })
    else await tx.insert(messages, { id, workspace, channelId, author: me, body })
    await tx.from(unsaved).where({ id }).delete()
  })
}

export async function drop(copy: Unsaved) {
  await db.from(unsaved).where({ id: copy.id }).delete()
}
