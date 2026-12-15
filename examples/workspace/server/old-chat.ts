import type { Mofu } from '@mofu-sync/durable-objects'
import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import type * as schema from './schema.ts'
import { messages } from './schema.ts'

// The chat as it was before Mofu: the server numbered the lines itself. No
// definition names this table, so it is synced to no one.
export const chatLines = sqliteTable(
  'chat_lines',
  {
    channelId: text().notNull(),
    seq: integer().notNull(),
    author: text().notNull(),
    body: text().notNull(),
    hiddenFrom: text(), // someone who had blocked the author
  },
  (t) => [primaryKey({ columns: [t.channelId, t.seq] }), index('chat_lines_seq').on(t.seq)],
)

// Called at every start, in one transaction. Once the old lines are gone there is nothing to do.
export function takeOldChat(mofu: Mofu<typeof schema, string>) {
  const lines = mofu.db.select().from(chatLines).orderBy(chatLines.seq).all()
  for (const { channelId, seq, author, body, hiddenFrom } of lines) {
    mofu.insert(
      messages,
      { id: `${channelId}/${seq}`, channelId, author, body },
      hiddenFrom ? { exclude: [hiddenFrom] } : {},
    )
  }
  mofu.db.delete(chatLines).run()
}
