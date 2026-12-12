import { any, column, counter, define, replace } from '@mofu-sync/drizzle'
import { yjs } from '@mofu-sync/yjs'
import * as personSchema from './person-schema.ts'
import * as schema from './schema.ts'

const { messages, reactions, tasks } = schema

// The tables that are synced, and the strategy of each column. The server
// imports this file; `mofu generate` writes out for every client the part
// they agree on: how a write is represented, not how it is resolved.

export const workspace = define({
  actor: 'workspace',
  schema,
  tables: {
    members: {},
    channels: {},
    tasks: {
      columns: [
        column(tasks.assignee, replace({ onConflict: 'reject' })),
        column(tasks.done, any()), // once done, done
        column(tasks.notes, yjs()), // edits by two people merge
        column(tasks.votes, counter()),
      ],
    },
    messages: { partitionBy: messages.channelId, paged: true },
    reactions: { follows: { table: messages, by: [reactions.messageId] } },
    blocks: {},
  },
})

export const person = define({
  actor: 'person',
  schema: personSchema,
  tables: { myTasks: {} },
})
