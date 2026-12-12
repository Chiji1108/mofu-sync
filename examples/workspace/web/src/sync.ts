import { mofu } from '@mofu-sync/sqlocal'
import { drizzle } from 'drizzle-orm/sqlite-proxy'
import { SQLocalDrizzle } from 'sqlocal/drizzle'
import * as schema from './schema.ts'

async function sessionToken(): Promise<string | null> {
  return null
}

// The app opens its database, as before. One file is one device: two tabs
// on the same file are one device seen twice, and a tab given another file
// is another device.
export const client = new SQLocalDrizzle({ databasePath: 'workspace.sqlite3', reactive: true })
export const db = drizzle(client.driver, client.batchDriver, { schema })

export const sync = await mofu(client, {
  server: 'https://workspace.example/sync',
  token: sessionToken,
  schema,
  schemaVersion: 1,
  tables: {
    tasks: { actor: 'workspace', counters: ['votes'] },
    messages: { actor: 'workspace', partitionBy: 'channelId', paged: true },
    reactions: { actor: 'workspace', goesWith: { table: 'messages', by: ['messageId'] } },
  },
})
