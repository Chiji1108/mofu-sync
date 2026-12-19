import { drizzle } from 'drizzle-orm/sqlite-proxy'
import { SQLocalDrizzle } from 'sqlocal/drizzle'
import { migrations } from '@mofu-sync/sqlocal'
import * as schema from './schema.ts'
import { me } from './session.ts'

// One file is one device of one person's. `?device=b` gives a tab a file of its own: two tabs stand for two devices.
const device = new URLSearchParams(location.search).get('device') ?? 'a'
const databasePath = `workspace-${me}-${device}.sqlite3`

// Each tab holds this from before it opens the file until it is gone. Who deletes the file (sign-out.ts) waits for all of them.
export const open = `open:${databasePath}`
export const letGo = await new Promise<() => void>((held) => void navigator.locks.request(open, { mode: 'shared' }, () => new Promise<void>(held)))

export const client = new SQLocalDrizzle({ databasePath, reactive: true })
export const db = drizzle(client.driver, client.batchDriver, { schema })

// What drizzle-kit wrote, run once each. Of two tabs, the second finds it done.
const files = Object.values(import.meta.glob<string>('../drizzle/*.sql', { query: '?raw', import: 'default', eager: true }))
export const migrate = migrations(client, files)
