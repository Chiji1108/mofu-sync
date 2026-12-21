import { open } from './sync.gen.ts'

// Open ?device=b in another tab to try a second, independent SQLite file.
export const device = new URLSearchParams(location.search).get('device') === 'b' ? 'b' : 'a'
export const db = await open({
  file: `quickstart-${device}.sqlite3`,
  identity: 'guest',
  server: '/sync',
  pollInterval: 1_000, // Short for the local demo. The SDK default is 30 seconds.
})
