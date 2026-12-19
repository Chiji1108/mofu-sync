import { mofu } from '@mofu-sync/client'
import { sqlocal } from '@mofu-sync/sqlocal'
import { client, migrate } from './db.ts'
import * as schema from './schema.ts'
import { list } from './sync.gen.ts'

// The database is handed to Mofu. From here on, a write to a synced table is sent, and what others wrote arrives in it.
export const sync = await mofu({
  database: sqlocal(client),
  migrate,
  identity: 'guest',
  schema,
  definitions: [list],
  server: `${location.origin}/sync`,
})

// One list, which everybody who opens this page shares. Holding it keeps its rows on this device and up to date.
export const everyone = sync.actor(list, 'everyone')
everyone.hold()
