import { drizzle } from 'drizzle-orm/sqlite-proxy'
import { SQLocalDrizzle } from 'sqlocal/drizzle'
import { migrations } from '@mofu-sync/sqlocal'
import * as schema from './schema.ts'

// The file the app always had. `?file=` gives a tab another, to stand for another device.
export const client = new SQLocalDrizzle({ databasePath: new URLSearchParams(location.search).get('file') ?? 'todos.sqlite3', reactive: true })
export const db = drizzle(client.driver, client.batchDriver, { schema })

// What drizzle-kit wrote, run once each. Of two tabs, the second finds it done.
const files = Object.values(import.meta.glob<string>('./drizzle/*.sql', { query: '?raw', import: 'default', eager: true }))
export const migrate = migrations(client, files)
