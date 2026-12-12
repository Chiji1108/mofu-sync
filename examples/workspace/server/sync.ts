import { counter, define, merge, onConflict } from '@mofu-sync/drizzle'
import { yjs } from '@mofu-sync/yjs'
import * as personSchema from './person-schema.ts'
import * as schema from './schema.ts'

const { messages, reactions, tasks } = schema

// What the server and every device agree on. The server imports this
// file; `mofu generate` writes it out for every client.

export const workspace = define({
  actor: 'workspace',
  schema,
  tables: {
    members: {},
    channels: {},
    tasks: {
      columns: [
        onConflict(tasks.assignee, 'reject'),
        onConflict(tasks.done, 'server'), // the server's function decides
        merge(tasks.notes, yjs()), // edits by two people merge
        counter(tasks.votes),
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
