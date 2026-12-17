import { define } from '@mofu-sync/drizzle'
import * as personSchema from './person-schema.ts'
import * as schema from './schema.ts'

// The two kinds of sync actor. `mofu generate` writes them out for every client.
export const workspace = define('workspace', schema)
export const person = define('person', personSchema)
