// The proposed API of the package for SQLocal, as types: SQLite in a
// browser, kept in the browser's own file system.

import type { SQLocal } from 'sqlocal'
import type { Database } from './client.ts'

/**
 * The client is the app's own SQLocal. Of the tabs that have one database
 * open, one sends and receives; the others write, and see what arrives.
 */
export declare function sqlocal(client: SQLocal): Database
