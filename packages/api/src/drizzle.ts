// The proposed API of the package that reads the app's tables from
// Drizzle, as types. It serves any client whose tables are Drizzle's,
// whatever SQLite they run on.

import type { InferSelectModel } from 'drizzle-orm'
import type { SQLiteTable } from 'drizzle-orm/sqlite-core'
import type { Tables } from './client.ts'
import type { Merged } from './merge.ts'

/** The app's Drizzle tables, by the names the app gives them. */
export type Schema = Record<string, SQLiteTable>
type Row<T extends SQLiteTable> = InferSelectModel<T>
type Col<T extends SQLiteTable> = keyof Row<T> & string
type TextCol<T extends SQLiteTable> = { [C in Col<T>]: Row<T>[C] extends string ? C : never }[Col<T>]
type CounterCol<T extends SQLiteTable> = { [C in Col<T>]: Row<T>[C] extends number ? C : never }[Col<T>]

/** What Mofu is told of one synced table. The columns are the Drizzle table's own. */
export type TableOptions<S extends Schema, K extends keyof S> = {
  /** The column that holds the name of the sync actor a row belongs to. */
  actor: TextCol<S[K]>
  /** Columns held as counters: what is sent is how much was added. */
  counters?: CounterCol<S[K]>[]
  /** Columns that merge: what is sent is what was added to the document. */
  merged?: { [C in Col<S[K]>]?: Merged<NonNullable<Row<S[K]>[C]>> }
  /** The column that says which partition a row is in. It never changes. */
  partitionBy?: Col<S[K]>
  /** Held by the page: the newest rows, and older ones as the app asks. */
  paged?: boolean
  /** The row each row of this table goes with, and the columns that hold its key. */
  goesWith?: { [P in Exclude<keyof S, K>]: { table: P; by: Col<S[K]>[] } }[Exclude<keyof S, K>]
  /** Rows that were in the table before it was first synced: sent and merged, or removed. */
  existing?: 'keep' | 'replace'
}

/** The tables that are synced. One not named here is the app's alone. */
export type Synced<S extends Schema> = { [K in keyof S]?: TableOptions<S, K> }

/** Names, columns and keys are read from the Drizzle tables; the rest is said here. */
export declare function tables<S extends Schema>(schema: S, synced: Synced<S>): Tables<S>
