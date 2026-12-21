import { messages } from './schema.ts'
import type { WorkspaceActor } from './workspace.ts'

type Line = { position: number; id: string; channelId: string; author: string; body: string; hiddenFrom: string | null }

// Import existing server data in bounded transactions. Expose a message
// and remove its staging row together so resume is safe after interruption.
function takeSome(ctx: DurableObjectState, mofu: WorkspaceActor['mofu']) {
  const sql = ctx.storage.sql
  const lines = sql.exec<Line>('SELECT * FROM chat_lines ORDER BY position LIMIT 1000').toArray()
  mofu.transaction(() => {
    for (const { id, channelId, author, body, hiddenFrom } of lines) {
      mofu.insert(messages, { id, channelId, author, body }, hiddenFrom ? { hiddenFrom: [hiddenFrom] } : {})
    }
    const last = lines.at(-1)
    if (last) sql.exec('DELETE FROM chat_lines WHERE position<=?', last.position)
  })
  return lines.length > 0
}

export async function takeOldChat(ctx: DurableObjectState, mofu: WorkspaceActor['mofu']) {
  while (takeSome(ctx, mofu)) await ctx.storage.sync() // Stored, before the next.
  ctx.storage.kv.put('oldChatCopied', true) // From here on, what changes is news.
}
