import { sql } from 'drizzle-orm'
import { db } from './db.ts'
import { sync } from './sync.ts'

// A migration that drops a column of a synced table. Mofu's triggers name
// the columns they watch, so it takes them off first and puts them back
// after. What is written inside is not sent: every device runs the same
// migration.
export async function dropPriority() {
  await sync.migrate(async () => {
    await db.run(sql`ALTER TABLE tasks DROP COLUMN priority`)
  })
}
