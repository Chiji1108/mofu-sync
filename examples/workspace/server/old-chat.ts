import type { Mofu } from '@mofu-sync/durable-objects'
import { lte } from 'drizzle-orm'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import type * as schema from './schema.ts'
import { messages } from './schema.ts'

// The chat as it was before Mofu: the server numbered the lines itself. No
// definition names this table, so it is synced to no one.
export const chatLines = sqliteTable('chat_lines', {
  position: integer().primaryKey(),
  id: text().notNull(), // made by the device that sent it
  channelId: text().notNull(),
  author: text().notNull(),
  body: text().notNull(),
  hiddenFrom: text(), // someone who had blocked the author
})

// The next lines, oldest first, in one transaction. False when none is left.
function takeSome(mofu: Mofu<typeof schema, string>) {
  const lines = mofu.db.select().from(chatLines).orderBy(chatLines.position).limit(1000).all()
  mofu.transaction(() => {
    for (const { id, channelId, author, body, hiddenFrom } of lines) {
      mofu.insert(messages, { id, channelId, author, body }, hiddenFrom ? { exclude: [hiddenFrom] } : {})
    }
    const last = lines.at(-1)
    if (last) mofu.db.delete(chatLines).where(lte(chatLines.position, last.position)).run()
  })
  return lines.length > 0
}

export async function takeOldChat(ctx: DurableObjectState, mofu: Mofu<typeof schema, string>) {
  while (takeSome(mofu)) await ctx.storage.sync() // Stored, before the next.
  ctx.storage.kv.put('oldChatCopied', true) // From here on, what changes is news.
}
