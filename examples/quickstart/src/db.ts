import { drizzle } from 'drizzle-orm/sqlite-proxy'
import { SQLocalDrizzle } from 'sqlocal/drizzle'
import { migrations } from '@mofu-sync/sqlocal'
import * as schema from './schema.ts'

// The app's own SQLite, in this browser. One file is one device: `?device=b` gives a tab another file, so two tabs stand for
// two devices.
export const device = new URLSearchParams(location.search).get('device') ?? 'a'
export const client = new SQLocalDrizzle({ databasePath: `quickstart-${device}.sqlite3`, reactive: true })
export const db = drizzle(client.driver, client.batchDriver, { schema })

// The SQL files Drizzle Kit wrote, run once each. An app with its own way of running migrations uses that.
const files = Object.values(import.meta.glob<string>('../drizzle/*.sql', { query: '?raw', import: 'default', eager: true }))
export const migrate = migrations(client, files)
