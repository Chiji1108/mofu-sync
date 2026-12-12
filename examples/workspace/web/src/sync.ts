import { mofu, passedOn } from '@mofu-sync/client'
import { tables } from '@mofu-sync/drizzle'
import { sqlocal } from '@mofu-sync/sqlocal'
import { yjs } from '@mofu-sync/yjs'
import { drizzle } from 'drizzle-orm/sqlite-proxy'
import { SQLocalDrizzle } from 'sqlocal/drizzle'
import type { Here, Moment } from './presence.ts'
import * as schema from './schema.ts'

async function sessionToken(): Promise<string | null> {
  return null
}

// The app opens its database, as before. One file is one device: two tabs
// on the same file are one device seen twice, and a tab given another file
// is another device.
export const client = new SQLocalDrizzle({ databasePath: 'workspace.sqlite3', reactive: true })
export const db = drizzle(client.driver, client.batchDriver, { schema })

export const sync = await mofu({
  // The SQLite the app runs on, and the library its tables are declared in.
  database: sqlocal(client),
  tables: tables(schema, {
    tasks: { actor: 'workspace', counters: ['votes'], merged: { notes: yjs() } },
    messages: { actor: 'workspace', partitionBy: 'channelId', paged: true },
    reactions: { actor: 'workspace', goesWith: { table: 'messages', by: ['messageId'] } },
  }),
  // What is passed on and not stored: where each person is, and a moment to share.
  passedOn: passedOn<Here, Moment>(),
  server: 'https://workspace.example/sync',
  token: sessionToken,
  schemaVersion: 1,
})
