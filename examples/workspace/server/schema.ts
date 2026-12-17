import { attachment, counter, resolve, synced } from '@mofu-sync/drizzle'
import { yjs } from '@mofu-sync/yjs'
import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import * as columns from '../shared/columns.ts'

// One workspace's sync actor. A table in `synced` is synced; the others are this actor's alone.

export const members = synced(sqliteTable('members', columns.member, (t) => [primaryKey({ columns: [t.userId] })]))
export const channels = synced(sqliteTable('channels', columns.channel))
export const tasks = synced(sqliteTable('tasks', columns.task), {
  columnStrategies: {
    assignee: resolve.rejectConflict(),
    done: resolve.any(), // once done, done
    notes: yjs(), // edits by two people merge
    votes: counter(),
  },
})
export const messages = synced(sqliteTable('messages', columns.message), (t) => ({ partitionBy: t.channelId, paged: true }))
export const reactions = synced(
  sqliteTable('reactions', columns.reaction, (t) => [primaryKey({ columns: [t.messageId, t.userId, t.emoji] })]),
  (t) => ({ parent: { table: messages, by: t.messageId } }),
)
export const files = synced(sqliteTable('files', columns.file), (t) => ({
  parent: { table: messages, by: t.messageId },
  columnStrategies: { file: attachment(), poster: attachment() },
}))
export const blocks = synced(sqliteTable('blocks', columns.block, (t) => [primaryKey({ columns: [t.blocker, t.blocked] })]))
export const reads = synced(sqliteTable('reads', columns.read, (t) => [primaryKey({ columns: [t.channelId, t.userId] })]), {
  columnStrategies: { readTo: resolve.max() }, // never moves back
})

// Not synced: whose own actor is still to hear that their tasks here changed.
export const tell = sqliteTable('tell', { person: text().primaryKey(), version: integer().notNull() })
