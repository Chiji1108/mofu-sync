import { mofu, passedOn } from '@mofu-sync/client'
import { tables } from '@mofu-sync/drizzle'
import { sqlocal } from '@mofu-sync/sqlocal'
import { token } from '@mofu-sync/better-auth'
import { yjs } from '@mofu-sync/yjs'
import { client } from './db.ts'
import type { Here, Moment } from './presence.ts'
import { authClient } from './session.ts'
import * as schema from './schema.ts'

// The app's database is already open and migrated (db.ts). Mofu is given
// it, and told which of its tables are synced.
export const sync = await mofu({
  // The SQLite the app runs on, and the library its tables are declared in.
  database: sqlocal(client),
  tables: tables(schema, {
    tasks: { actor: 'workspace', counters: ['votes'], merged: { notes: yjs() } },
    messages: { actor: 'workspace', partitionBy: 'channelId', paged: true },
    reactions: { actor: 'workspace', goesWith: { table: 'messages', by: ['messageId'] } },
    members: { actor: 'workspace' },
    channels: { actor: 'workspace' },
    blocks: { actor: 'workspace' },
    // Rows of the person's own sync actor, not of a workspace.
    myTasks: { actor: 'person' },
  }),
  // What is passed on and not stored: where each person is, and a moment to share.
  passedOn: passedOn<Here, Moment>(),
  server: 'https://workspace.example/sync',
  token: token(authClient),
  schemaVersion: 1,
})
