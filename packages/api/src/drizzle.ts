// The proposed API of the package that reads the app's tables from
// Drizzle, as types. It makes a sync definition from the actor's Drizzle
// tables, and on a device says which of the device's tables hold it.

import type { InferSelectModel } from 'drizzle-orm'
import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core'
import type { Tables } from './client.ts'
import type { Definition } from './definition.ts'
import type { Merged } from './merge.ts'

export type { Definition, Manifest } from './definition.ts'

/** The app's Drizzle tables, by the names the app gives them. */
export type Schema = Record<string, SQLiteTable>

/** A column of one table. A column of another table is not one of these. */
type ColumnOf<T extends SQLiteTable> = T['_']['columns'][keyof T['_']['columns']]
/** A number that is never null. */
type NumberColumn = SQLiteColumn & { _: { data: number; notNull: true } }

declare const rule: unique symbol
/** What is said of one column: how changes to it meet. */
export type ColumnRule<C extends SQLiteColumn> = { readonly [rule]: C }

/**
 * A rule for a column where two values meet. Nothing said, the value that
 * arrives last stands. `reject` refuses a value made on an older one.
 * `server` leaves it to a function the server is given (`policy.decide`);
 * a device shows its own value until the server's arrives.
 */
export declare function when<C extends SQLiteColumn>(column: C, rule: 'last' | 'reject' | 'server'): ColumnRule<C>
/** A counter: what is sent is how much was added. */
export declare function counter<C extends NumberColumn>(column: C): ColumnRule<C>
/** A column that merges as a document of a format. */
export declare function merge<C extends SQLiteColumn>(column: C, format: Merged<NonNullable<C['_']['data']>>): ColumnRule<C>

/** What is said of one synced table. Its name, columns and key are read from the Drizzle table. */
export type TableOptions<S extends Schema, K extends keyof S> = {
  /** The column that says which partition a row is in. It never changes. */
  partitionBy?: ColumnOf<S[K]>
  /** Held by the page: the newest rows, and older ones as a device asks. */
  paged?: boolean
  /**
   * The row each row of this table follows, and the columns that hold its
   * key. A row is held where its parent is held, by partition and by page;
   * it is kept from whoever its parent is kept from; and it is deleted
   * with its parent.
   */
  follows?: { table: S[Exclude<keyof S, K>]; by: ColumnOf<S[K]>[] }
  /** Rules for columns: a counter, a column that merges, or what to do when two values meet. */
  columns?: ColumnRule<ColumnOf<S[K]>>[]
}

/**
 * A definition where it is written. `S` is the type of the tables it was
 * made from; the server is given this. In memory it also holds the
 * formats of its merging columns; the manifest names them.
 */
export type Defined<S extends Schema> = Definition & { readonly schema: S }

/**
 * A sync definition, from the tables of one kind of sync actor. A table
 * not named in `tables` is the actor's alone. The server imports what
 * this gives; `mofu generate` writes it out for every client.
 */
export declare function define<S extends Schema>(definition: {
  /** The name of this kind of sync actor. */
  actor: string
  /** The actor's tables, as Drizzle declares them. */
  schema: S
  /** The tables that are synced. */
  tables: { [K in keyof S]?: TableOptions<S, K> }
}): Defined<S>

/** One kind of sync actor a device holds, and where its rows are in the device's tables. */
export type Holds<S extends Schema> = {
  /** The generated definition. */
  definition: Definition
  /**
   * The column, in each of the device's tables for this definition, that
   * holds the name of the sync actor a row belongs to. A device holds
   * many actors in one table; an actor's own table has no such column.
   */
  actor: string
  /** Rows that were in a table before it was first synced: sent and merged, or removed. */
  existing?: { [K in keyof S]?: 'keep' | 'replace' }
}

/**
 * The device's tables for each definition, found by their names. That
 * they match (the key, each column's type, the actor column) is checked
 * against the database when it is opened.
 */
export declare function tables<S extends Schema>(schema: S, holds: Holds<S>[]): Tables<S>
