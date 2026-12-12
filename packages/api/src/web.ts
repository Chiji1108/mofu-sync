// The proposed API of the browser client, as types. Nothing here is
// implemented: it is here so that the code on the site is checked by a
// compiler, and so that what cannot be said in types shows.

import type { SQLocalDrizzle } from 'sqlocal/drizzle'
import type { InferSelectModel } from 'drizzle-orm'
import type { SQLiteTable } from 'drizzle-orm/sqlite-core'

/** The app's Drizzle tables, by the names the app gives them. */
export type Schema = Record<string, SQLiteTable>
export type Row<T extends SQLiteTable> = InferSelectModel<T>

type Col<T extends SQLiteTable> = keyof Row<T> & string
type TextCol<T extends SQLiteTable> = { [C in Col<T>]: Row<T>[C] extends string ? C : never }[Col<T>]
type CounterCol<T extends SQLiteTable> = { [C in Col<T>]: Row<T>[C] extends number ? C : never }[Col<T>]

/** What Mofu is told of one synced table. The columns are the Drizzle table's own. */
type TableOptions<S extends Schema, K extends keyof S> = {
  /** The column that holds the name of the sync actor a row belongs to. */
  actor: TextCol<S[K]>
  /** Columns held as counters: what is sent is how much was added. */
  counters?: CounterCol<S[K]>[]
  /** The column that says which partition a row is in. It never changes. */
  partitionBy?: Col<S[K]>
  /** Held by the page: the newest rows, and older ones as the app asks. */
  paged?: boolean
  /** The row each row of this table goes with, and the columns that hold its key. */
  goesWith?: { [P in Exclude<keyof S, K>]: { table: P; by: Col<S[K]>[] } }[Exclude<keyof S, K>]
  /** Rows that were in the table before it was first synced: sent and merged, or removed. */
  existing?: 'keep' | 'replace'
}

export type Options<S extends Schema> = {
  /** Where the app's Worker is. A sync actor's name is added to it. */
  server: string
  /** Asked for before each connection: what the app's Worker knows the person by. */
  token(): Promise<string | null>
  schema: S
  /** The number of the app's schema for its synced tables. */
  schemaVersion: number
  /** The tables that are synced. One not named here is the app's alone. */
  tables: { [K in keyof S]?: TableOptions<S, K> }
}

/** A change of the app's that did not hold, and why. */
export type Told<S extends Schema> = {
  actor: string
  table: keyof S
  key: Record<string, unknown>
  why:
    | { kind: 'rejected'; reason: string } // the app's check on the server, or a column's rule
    | { kind: 'gone' } // the row was deleted, or made again, before the change arrived
    | { kind: 'removed' } // the database was put back from a copy; whether it was applied is not known
}

export type Status =
  | 'offline' // not connected; changes are kept and sent later
  | 'syncing' // connected, with changes still to send or to receive
  | 'synced' // nothing to send, and everything received
  | 'update-needed' // the server no longer takes this app's schema
  | 'refused' // the person may not connect to this sync actor, or it has ended

/** How much of a partition this device holds. */
export type Held = {
  /** Every row from the first is held: there is nothing older to ask for. */
  fromTheFirst: boolean
}

export type Partition = {
  /** Take the newest page, and every new row from now on. */
  want(): Promise<Held>
  /** Take the page before what is held. */
  older(): Promise<Held>
  /** Stop receiving it, and remove its rows from this device. */
  letGo(): Promise<void>
}

/** One sync actor this device holds. */
export type Actor<S extends Schema> = {
  status(listener: (status: Status) => void): () => void
  /** One partition of a table. */
  partition<K extends keyof S>(table: K, value: string): Partition
  /** Rows by their keys, brought in over the socket and held from then on. */
  fetch<K extends keyof S>(table: K, keys: Partial<Row<S[K]>>[]): Promise<void>
  /** Where a row stands in the order rows reached the server. Null until the server has confirmed it. */
  arrival<K extends keyof S>(table: K, key: Partial<Row<S[K]>>): Promise<number | null>
}

export type Mofu<S extends Schema> = {
  /** Begin holding a sync actor. Its rows arrive in the app's tables. */
  open(actor: string): Promise<Actor<S>>
  /** Stop holding it. Its rows are removed from this device; nothing is deleted on the server. */
  close(actor: string): Promise<void>
  /** Changes that did not hold. The rows are already as the server has them. */
  told(listener: (told: Told<S>) => void): () => void
  /** A migration that drops a column, or rebuilds or drops a synced table. What it writes is not sent. */
  migrate(migration: () => Promise<void>): Promise<void>
  /** Whether the browser has promised to keep the database (`navigator.storage.persist()`). */
  kept(): Promise<boolean>
}

/**
 * The client is the app's own SQLocal, already open and migrated. Mofu's
 * tables and triggers are made to match the app's tables here. Of the tabs
 * that have one database open, one sends and receives; the others write,
 * and see what arrives.
 */
export declare function mofu<S extends Schema>(client: SQLocalDrizzle, options: Options<S>): Promise<Mofu<S>>
