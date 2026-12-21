import { sqlocal } from '@mofu-sync/sqlocal'
import { SQLocal } from 'sqlocal'
import { open } from './sync.gen.ts'

// Open ?device=b in another tab to try a second, independent SQLite file.
export const device = new URLSearchParams(location.search).get('device') ?? 'a'
const client = new SQLocal({ databasePath: `quickstart-${device}.sqlite3`, reactive: true })
export const db = await open({
  database: sqlocal(client),
  identity: 'guest',
  server: `${location.origin}/sync`,
  pollInterval: 1_000, // Short for the local demo. The SDK default is 30 seconds.
})
