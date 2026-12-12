// The proposed API of the server, as types. Nothing here is implemented:
// it is here so that the code on the site is checked by a compiler, and so
// that what cannot be said in types shows.

import type { InferInsertModel, InferSelectModel } from 'drizzle-orm'
import type { DrizzleSqliteDODatabase } from 'drizzle-orm/durable-sqlite'
import type { SQLiteTable } from 'drizzle-orm/sqlite-core'

/** The app's Drizzle tables, by the names the app gives them. */
export type Schema = Record<string, SQLiteTable>
export type Row<T extends SQLiteTable> = InferSelectModel<T>
type Col<T extends SQLiteTable> = keyof Row<T> & string
/** Columns that may be counters: numbers that are never null. */
type CounterCol<T extends SQLiteTable> = { [C in Col<T>]: Row<T>[C] extends number ? C : never }[Col<T>]

/** The sync actor's own database. The app's functions are called inside the transaction, and are synchronous. */
export type Db<S extends Schema> = DrizzleSqliteDODatabase<S>

// ------------------------------------------------------------- columns

declare const brand: unique symbol
export type Counter = { [brand]: 'counter' }
export type Paged = { [brand]: 'paged' }
export type Rejected = { [brand]: 'rejected' }
export type Duration = { [brand]: 'duration' }
export type Layer = { [brand]: 'layer' }

export declare function counter(): Counter
export declare function paged(options: { pageSize: number }): Paged
export declare function days(n: number): Duration

type Conflict<V> = { conflict: 'last' | 'reject' | ((held: V, arriving: V) => V) }
type Columns<T extends SQLiteTable> = {
  [C in Col<T>]?: C extends CounterCol<T> ? Conflict<Row<T>[C]> | Counter : Conflict<Row<T>[C]>
}

// -------------------------------------------------------------- checks

/** One change of a device's, as it would be written: the column rules have been applied. */
export type Change<T extends SQLiteTable> =
  | { kind: 'insert'; values: InferInsertModel<T> }
  | { kind: 'update'; row: Row<T>; values: Partial<Row<T>>; amounts: Partial<Record<CounterCol<T>, number>> }
  | { kind: 'delete'; row: Row<T> }

/** Nothing accepts the change as it is. */
export type Answer<T extends SQLiteTable, I> = void | Rejected | { values?: Partial<Row<T>>; keptFrom?: I[] }
export declare function reject(reason: string): Rejected

// -------------------------------------------------------------- tables

type TableOptions<S extends Schema, K extends keyof S, I> = {
  /** The column that says which partition a row is in. It never changes. */
  partitionBy?: Col<S[K]>
  /** The row each row of this table goes with, and the columns that hold its key. */
  goesWith?: { [P in Exclude<keyof S, K>]: { table: P; by: Col<S[K]>[] } }[Exclude<keyof S, K>]
  sync?: Paged
  write?(identity: I, change: Change<S[K]>, db: Db<S>): Answer<S[K], I>
  columns?: Columns<S[K]>
}

export type Options<S extends Schema, I> = {
  schema: S
  /** The tables that are synced. One not named here is the app's alone. */
  tables: { [K in keyof S]?: TableOptions<S, K, I> }
  forgetDeletesAfter: Duration | 'never'
  /** May this identity connect, and may it write? */
  connect(identity: I, db: Db<S>): 'write' | 'read' | null
  /** Called after each transaction that changed synced tables. */
  changed?(changes: Changes): void
  use?: Layer[]
}

export type Changes = { after: number; version: number }
export type Since = Changes & { restart: boolean }

// --------------------------------------------------------------- actor

export type Mofu<S extends Schema, I> = {
  fetch(request: Request): Promise<Response>
  webSocketMessage(ws: WebSocket, message: ArrayBuffer | string): void
  webSocketClose(ws: WebSocket): void
  alarm(): Promise<void>

  /** The app's own writes. Each is given a version and passed on like a device's. */
  insert<T extends S[keyof S]>(table: T, row: InferInsertModel<T>): void
  update<T extends S[keyof S]>(table: T, key: Partial<Row<T>>, values: Partial<Row<T>>): void
  add<T extends S[keyof S]>(table: T, key: Partial<Row<T>>, amounts: Partial<Record<CounterCol<T>, number>>): void
  delete<T extends S[keyof S]>(table: T, key: Partial<Row<T>>): void

  /** Everything changed after a version, in the tables named. */
  since(version: number, options: { tables: S[keyof S][] }): Since
  /** Close an identity's sockets. */
  turnAway(identity: I): void
}

export declare function mofu<S extends Schema, I = string>(ctx: DurableObjectState, options: Options<S, I>): Mofu<S, I>

// -------------------------------------------------------------- worker

/** Where each actor's epoch, and whether it has ended, is kept. */
export type ControlPlane = { [brand]: 'control' }
export declare function d1(database: D1Database): ControlPlane

/**
 * Send a device's request on to its sync actor. Reads the actor's row in
 * the control plane (making it if this is the first time), and tells the
 * actor its epoch and who is asking.
 */
export declare function toActor<I = string>(
  request: Request,
  to: { actors: DurableObjectNamespace; name: string; control: ControlPlane; identity: I },
): Promise<Response>
