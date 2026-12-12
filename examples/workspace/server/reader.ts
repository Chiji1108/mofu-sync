import { basin } from '@mofu-sync/basin'
import { d1, projection } from '@mofu-sync/d1'
import { reader, type Stream } from '@mofu-sync/k2'
import * as schema from './schema.ts'

type Env = {
  CHANGES: Stream
  CONTROL: D1Database
  SEARCH: D1Database
  HISTORY: { send(records: object[]): Promise<void> }
}

// A Worker of its own, on a timer: it follows every workspace's changes.

export default reader<Env>((env) => ({
  stream: env.CHANGES,
  control: d1(env.CONTROL),
  into: [
    // Messages of every workspace in one database, to search across them,
    // and the members, to say whose they are to read.
    projection({ database: env.SEARCH, schema, tables: ['messages', 'members'] }),
    // Every change, to ask about later. It may have gaps, and they are recorded.
    basin({ pipeline: env.HISTORY }),
  ],
}))
