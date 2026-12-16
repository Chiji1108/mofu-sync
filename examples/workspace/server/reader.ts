import { projection } from '@mofu-sync/d1'
import { reader, type Stream } from '@mofu-sync/k2'
import * as schema from './schema.ts'
import { tellAllAgain } from './workspaces.ts'

type Env = { CHANGES: Stream; SEARCH: D1Database; DB: D1Database }

// A Worker of its own, on a timer: it follows every workspace's rows.

export default reader<Env>((env) => ({
  stream: env.CHANGES,
  // Messages of every workspace in one database, to search across them,
  // and the members, to say whose they are to read.
  into: projection({ database: env.SEARCH, schema, tables: ['messages', 'members'] }),
  // The first time, and when it was away for too long: every workspace tells of itself again.
  missed: () => tellAllAgain(env),
}))
