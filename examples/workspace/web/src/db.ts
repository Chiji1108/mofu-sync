import { drizzle } from 'drizzle-orm/sqlite-proxy'
import { SQLocalDrizzle } from 'sqlocal/drizzle'
import * as schema from './schema.ts'
import { me } from './session.ts'

// One file is one device of one person's. `?device=b` gives a tab a file of its own: two tabs stand for two devices.
const device = new URLSearchParams(location.search).get('device') ?? 'a'
export const client = new SQLocalDrizzle({ databasePath: `workspace-${me}-${device}.sqlite3`, reactive: true })
export const db = drizzle(client.driver, client.batchDriver, { schema })

// What drizzle-kit wrote, in order. How many of them this file has had is kept in it.
const steps = Object.values(import.meta.glob<string>('../drizzle/*.sql', { query: '?raw', import: 'default', eager: true }))
export async function migrate() {
  const [held] = await client.sql<{ user_version: number }>('PRAGMA user_version')
  for (let i = held!.user_version; i < steps.length; i++) {
    const statements = steps[i]!.split('--> statement-breakpoint')
    await client.batch((sql) => [...statements.map((s) => sql(s)), sql(`PRAGMA user_version = ${i + 1}`)])
  }
}
