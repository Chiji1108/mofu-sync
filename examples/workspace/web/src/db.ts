import { drizzle } from 'drizzle-orm/sqlite-proxy'
import { SQLocalDrizzle } from 'sqlocal/drizzle'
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

// What drizzle-kit wrote, in order. How many of them this file has had is kept in it. Of two tabs, the second finds it done.
const steps = Object.values(import.meta.glob<string>('../drizzle/*.sql', { query: '?raw', import: 'default', eager: true }))
export const migrate = () =>
  client.transaction(async (tx) => {
    const [held] = await tx.sql<{ user_version: number }>('PRAGMA user_version')
    for (let i = held!.user_version; i < steps.length; i++) {
      for (const statement of steps[i]!.split('--> statement-breakpoint')) await tx.sql(statement)
      await tx.sql(`PRAGMA user_version = ${i + 1}`)
    }
  })
