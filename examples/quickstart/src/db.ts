import { drizzle } from 'drizzle-orm/sqlite-proxy'
import { SQLocalDrizzle } from 'sqlocal/drizzle'
import * as schema from './schema.ts'

// The app's own SQLite, in this browser. One file is one device: `?device=b` gives a tab another file, so two tabs stand for
// two devices.
export const device = new URLSearchParams(location.search).get('device') ?? 'a'
export const client = new SQLocalDrizzle({ databasePath: `quickstart-${device}.sqlite3`, reactive: true })
export const db = drizzle(client.driver, client.batchDriver, { schema })

// What Drizzle Kit wrote, in order. How many of them this file has had is kept in it.
const steps = Object.values(import.meta.glob<string>('../drizzle/*.sql', { query: '?raw', import: 'default', eager: true }))
export const migrate = () =>
  client.transaction(async (tx) => {
    const [held] = await tx.sql<{ user_version: number }>('PRAGMA user_version')
    for (let i = held!.user_version; i < steps.length; i++) {
      for (const statement of steps[i]!.split('--> statement-breakpoint')) await tx.sql(statement)
      await tx.sql(`PRAGMA user_version = ${i + 1}`)
    }
  })
