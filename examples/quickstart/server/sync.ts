import { define } from '@mofu-sync/drizzle'
import * as schema from './schema.ts'

// A kind of sync actor: a list, with the tables it syncs. `mofu generate` writes this out for the browser.
export const list = define('list', schema)
