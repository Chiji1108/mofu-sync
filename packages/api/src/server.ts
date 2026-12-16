// The proposed API of the server, as types. Nothing here is implemented:
// it is here so that the code on the site is checked by a compiler, and so
// that what cannot be said in types shows.

import type { InferInsertModel, InferSelectModel, SQL } from 'drizzle-orm'
import type { DrizzleSqliteDODatabase } from 'drizzle-orm/durable-sqlite'
import type { SQLiteTable } from 'drizzle-orm/sqlite-core'
import type { Manifest } from './definition.ts'
import type { Defined, Rejected } from '@mofu-sync/drizzle'

export { reject, type Rejected } from '@mofu-sync/drizzle'
export { custom, type Merged, type Payload } from './merge.ts'
export type { Definition, Manifest } from './definition.ts'

/** The app's Drizzle tables, by the names the app gives them. */
export type Schema = Record<string, SQLiteTable>
export type Row<T extends SQLiteTable> = InferSelectModel<T>
type Col<T extends SQLiteTable> = keyof Row<T> & string
/** Columns that may be counters: numbers that are never null. */
type CounterCol<T extends SQLiteTable> = { [C in Col<T>]: Row<T>[C] extends number ? C : never }[Col<T>]

/** The sync actor's own database. The app's functions are called inside the transaction, and are synchronous. */
export type Db<S extends Schema> = DrizzleSqliteDODatabase<S>

// ------------------------------------------------------------- values

declare const brand: unique symbol
export type Duration = { [brand]: 'duration' }
export type Layer = { [brand]: 'layer' }

export declare function days(n: number): Duration
export declare function hours(n: number): Duration

// -------------------------------------------------------------- policy

/** One change of a device's, as the app's check is given it: each column's writes have been resolved. */
export type Write<T extends SQLiteTable, I> = {
  /** Who is writing: the socket's identity. */
  identity: I
  /** The row as the actor holds it now. Null for an insert, unless it meets a row another device made. */
  before: Row<T> | null
  /** The row as it would be once written. Null for a delete. */
  after: Row<T> | null
  /** What the device sent: the columns it set, and how much it added to each counter. */
  changed: { values: Partial<Row<T>>; amounts: Partial<Record<CounterCol<T>, number>> }
}

/**
 * Whom a row is sent to, said where it is made: `exclude` names the
 * identities it is never sent to, `include` the only identities it is sent
 * to. Neither is everyone.
 */
export type Visibility<I> = { exclude?: I[]; include?: undefined } | { include: I[]; exclude?: undefined }

/**
 * What a check answers. Nothing accepts the change as it is. `values` sets
 * columns the change carries. A row's visibility is said only where the
 * row is made. The writer must be among those the row is sent to: a check that
 * leaves the writer out is refused, and Mofu does not add them.
 */
export type Answer<T extends SQLiteTable, I> =
  | void
  | Rejected
  | ({ values?: Partial<Row<T>> } & Visibility<I>)

/**
 * What an identity may do, or null for nothing. `membership` names which time it was let in: where it is another than a device last
 * connected under, what that device has not sent is handed back to the app there, and not sent. Left out, whoever is let
 * in again goes on where they were.
 */
export type Access = 'read' | 'write' | { access: 'read' | 'write'; membership?: string } | null

/**
 * What only the server decides. None of it is in the sync contract, and
 * no device can work it out: who may connect, and what each may
 * write. How a column's writes are resolved is the server's alone too, and is said in the definition.
 */
export type Policy<S extends Schema, I> = {
  /**
   * May this identity connect, and may it write? It is asked when a device connects, before anything a device says is acted on, when the
   * actor starts, of whoever stayed connected, and at `recheck`. It is synchronous.
   */
  connect(identity: I, db: Db<S>): Access
  /** The app's check on each change to a table, in the transaction that would apply it. A table with none takes every change. */
  write?: { [K in keyof S]?: (write: Write<S[K], I>, db: Db<S>) => Answer<S[K], I> }
  /**
   * What devices relay through this actor and it does not store. Nothing
   * accepts; `exclude` names who is not sent it. Left out, any identity
   * that may connect may say anything to all the others.
   */
  passedOn?: {
    presence?(identity: I, value: unknown, db: Db<S>): void | Rejected | { exclude: I[] }
    broadcast?(identity: I, event: unknown, db: Db<S>): void | Rejected | { exclude: I[] }
  }
}

// --------------------------------------------------------------- actor

/** What `mofu()` is given in a Durable Object. */
export type Options<S extends Schema, I> = {
  /** What this actor and its devices agree on: the tables that are synced, and how. */
  definition: Defined<S>
  /**
   * Where what is known of this actor outside it is kept. The actor reads its
   * row each time it starts, before anything else (and makes it the first
   * time), by the name it was reached by: an actor reached by an id without
   * a name does not start.
   */
  control: ControlPlane
  /** Manifests of earlier builds of the app that may still connect. A device on any other is told to update. */
  takes?: Manifest[]
  /** What only the server decides. */
  policy: Policy<S, I>
  /** The most rows read for one page, by table: 50 of a paged table and 1,000 of another, where it is not said. */
  pageSize?: { [K in keyof S]?: number }
  /**
   * How long a delete is remembered, counted from when the row was deleted, by
   * the actor's clock. A device that was away for longer is sent the tables
   * whole when it connects. Until then an insert made without knowing of the
   * delete is answered *gone*; after it, such an insert makes the row
   * again. The result of a client's last batch may be dropped after the
   * same period, and an operation of that batch is then told *removed*.
   */
  tombstoneRetention: Duration | 'never'
  /**
   * Where the bytes of attachments are kept, the largest one taken, and
   * how long one stays that no row references. Left out, the actor takes
   * no attachment, and a reference in a row is refused.
   */
  attachments?: { store: AttachmentStore; maxBytes: number; releaseAfter: Duration }
  /**
   * Called as the last part of every transaction that changed synced tables, the
   * app's own writes and those of devices alike; several times where it
   * changed more than 1 MB. What it writes to the actor's database is
   * kept with the change. Where it throws, that is undone and the change stands:
   * what it was to be told is kept in the event log, and it is called again later, in order,
   * each time in a transaction of its own. The devices hear once the transaction has
   * committed. What it begins outside the actor is the app's to make sure of.
   */
  changed?(changes: Changes<S>): void | undefined
  /** What is done outside the actor: copies in R2, each change delivered to a stream. */
  use?: Layer[]
}

/** One row as it changed: the whole row for an insert; for an update the columns set, and what they held before. */
export type RowChange<S extends Schema> = {
  [K in keyof S]:
    | { table: K; kind: 'insert'; row: Row<S[K]> }
    | { table: K; kind: 'update'; row: Row<S[K]>; values: Partial<Row<S[K]>>; was: Partial<Row<S[K]>> }
    | { table: K; kind: 'delete'; row: Row<S[K]> }
}[keyof S]

/**
 * A moment of an actor's history. A restored actor goes on from an earlier
 * version, under a greater epoch: so of two moments the later is the one of
 * the greater epoch, and within one epoch the one of the greater version.
 */
export type ActorVersion = { epoch: number; version: number }
/** What one transaction changed, or a part of one that changed more than 1 MB: the moment after it, and the version before it, of the same epoch. */
export type Changes<S extends Schema> = ActorVersion & { after: number; changes: RowChange<S>[] }
/** What a row has come to: the whole row where it was made since; the row and the columns written since; or that it is gone, with its key alone. */
export type RowState<S extends Schema> = {
  [K in keyof S]:
    | { table: K; kind: 'insert'; row: Row<S[K]> }
    | { table: K; kind: 'update'; row: Row<S[K]>; values: Partial<Row<S[K]>> }
    | { table: K; kind: 'delete'; row: Partial<Row<S[K]>> }
}[keyof S]
/** `fullResync` says the changes are the tables whole, not what follows `after`. */
export type Since<S extends Schema> = ActorVersion & { after: number; changes: RowState<S>[]; fullResync: boolean }

/** What `mofu()` gives back in a Durable Object. */
export type Mofu<S extends Schema, I> = {
  /** The actor's database, for reading and for tables that are not synced. */
  db: Db<S>
  /** The Durable Object's own handlers, which the app's class forwards to. */
  fetch(request: Request): Promise<Response>
  /** Called from the Durable Object's handler of the same name. */
  webSocketMessage(ws: WebSocket, message: ArrayBuffer | string): void
  /** Called from the Durable Object's handler of the same name. */
  webSocketClose(ws: WebSocket): void
  /**
   * Called from the Durable Object's handler of the same name, before the app's own work there. It does what is due of Mofu's
   * and sets the alarm for what is next, where none is set or only a later one. It does not throw.
   */
  alarm(): Promise<void>

  /**
   * The app's own writes. Each is given a version and relayed like a device's.
   * No check is asked, so whom a new row is sent to is said here: nothing said,
   * it is everyone.
   */
  insert<T extends S[keyof S]>(table: T, row: InferInsertModel<T>, visibility?: Visibility<I>): void
  /** Set columns of a row, named by its key's columns. */
  update<T extends S[keyof S]>(table: T, key: Partial<Row<T>>, values: Partial<Row<T>>): void
  /** Add to a row's counters. A counter is added to, never set. */
  add<T extends S[keyof S]>(table: T, key: Partial<Row<T>>, amounts: Partial<Record<CounterCol<T>, number>>): void
  /**
   * Restart columns of a row: each holds the value given, and a new generation of it begins.
   * A write a device made on the generation before no longer reaches the column, whatever the column's strategy.
   */
  restartColumns<T extends S[keyof S]>(table: T, key: Partial<Row<T>>, values: Partial<Row<T>>): void
  /** Delete a row, named by its key's columns. */
  delete<T extends S[keyof S]>(table: T, key: Partial<Row<T>>): void

  /**
   * What the rows of the tables named have come to since a moment. A row made
   * and deleted since is not in it, so it is for a receiver that stands at that
   * moment, and no other. The tables whole where nothing follows on from it:
   * it is null, it is of another epoch, or deletes made since it are no longer
   * remembered.
   */
  since(after: ActorVersion | null, options: { tables: S[keyof S][] }): Since<S>
  /**
   * Say that what an identity may do has changed. `connect` is asked again for each of its connections, and one that may not stay is told
   * so and closed. Said in the transaction that makes the change, it is done where that commits and only there, before anything
   * more is sent. Left out, whoever is connected goes on being sent what is written until their connection ends.
   */
  recheck(identity: I): void
  /** Say something once to whoever is connected now. It is not stored. */
  broadcast(event: unknown): void
  /**
   * Several writes of the app's as one transaction: where `writes` throws, none is
   * kept. It is synchronous. An async function is refused by the type, and where
   * one is given all the same this throws and does not begin it. One that only gives back
   * a promise is undone, but what it began goes on, outside the transaction. One inside another is a
   * part of it, and is kept or not as the outer one is.
   */
  transaction(writes: () => void | undefined): void
}

export declare function mofu<S extends Schema, I = string>(ctx: DurableObjectState, options: Options<S, I>): Mofu<S, I>

/**
 * The order in which rows reached the actor, for a query of the app's: to
 * select, to order by, or to compare. Each row of a synced table has a number
 * of its own, greater than that of every row before it, and keeps it. The
 * numbers are not consecutive, so rows are counted and not subtracted. It is
 * for reading, and for tables that are synced.
 */
export declare function arrival(table: SQLiteTable): SQL<number>

/**
 * Whether a row is one the actor sends to this identity, for a query of the
 * app's: it is for everyone, or the check that let it in did not leave the identity
 * out. Of a row that follows a parent, the parent must be too. It is what
 * decides what a device is sent, and it never changes for a row. It says
 * nothing of whether the identity may connect to the actor, which the app asks
 * itself, nor of whether a device holds the row now. For tables that are synced.
 */
export declare function visibleTo(table: SQLiteTable, identity: string | number): SQL<boolean>

// -------------------------------------------------------------- worker

/** Where each actor's epoch, and whether it has ended, is kept. */
export type ControlPlane = { [brand]: 'control' }
export declare function d1(database: D1Database): ControlPlane

/**
 * Send a device's request on to its sync actor, and tell the actor who is
 * asking. `identity` is null where nobody is signed in: the device is told
 * so, and the actor is not woken.
 *
 * A request for an attachment is answered here, in the Worker: the actor
 * says whether this identity may, and the bytes go between the device and
 * `files` without passing through the actor. `files` is the store the
 * actor was given.
 */
export declare function toActor<I = string>(
  request: Request,
  to: { actors: DurableObjectNamespace; name: string; identity: I | null; files?: AttachmentStore },
): Promise<Response>

type Actor = { actors: DurableObjectNamespace; name: string }

/**
 * Restore an actor as it was at a moment. The actor raises its epoch, goes back
 * and starts again; every device then takes it whole. Returns once the actor
 * that started is seen to have gone back, and throws where it is not: it may
 * then be called again.
 */
export declare function restore(actor: Actor & { to: Date }): Promise<void>
/** End an actor: marked ended, said downstream, then its storage deleted. */
export declare function end(actor: Actor): Promise<void>
/** The actors there are, and those that have ended. */
export declare function actors(control: ControlPlane): Promise<{ name: string; epoch: number; state: 'live' | 'ended' }[]>

// ---------------------------------------------------------- downstream

/** Copies of the actor in R2, for a device that starts over. */
export declare function r2(options: { bucket: R2Bucket }): Layer

/** Where an actor keeps the bytes of attachments. */
export type AttachmentStore = { [brand]: 'attachments' }
/**
 * Attachments in an R2 bucket, by its binding. The Worker writes to the
 * bucket and reads from it, and no one else needs to: it has no public
 * address, no CORS rules and no API token.
 */
export declare function attachments(options: { bucket: R2Bucket }): AttachmentStore

/** A stream. K2 has no type in workers-types yet. */
export type Stream = { [brand]: 'stream' }
/**
 * How long a change waits for a destination that cannot be reached. An older one
 * is dropped, and the destination is told which versions it was not given. `never`: none is
 * dropped, and the event log grows until the destination is back.
 */
export type Undelivered = { undeliveredRetention: Duration | 'never' }
/** Each change delivered downstream, to a stream. */
export declare function k2(options: { stream: Stream } & Undelivered): Layer

/** Where a reader puts what it reads. */
export type Into = { [brand]: 'into' }
/**
 * The actors' rows as tables in D1. Each has two columns more: `actor`,
 * the name of the actor a row came from, and the row's visibility:
 * `excluded`, a JSON list of the identities it is never sent to, and
 * `included`, a JSON list of the only ones it is sent to, or null.
 */
export declare function projection<S extends Schema>(options: { database: D1Database; schema: S; tables: (keyof S)[] }): Into
/** Every change kept, in Basin. */
export declare function basin(options: { pipeline: { send(records: object[]): Promise<void> } }): Into

/** A Worker that reads the stream on a timer. */
export declare function reader<Env>(options: (env: Env) => { stream: Stream; control: ControlPlane; into: Into[] }): ExportedHandler<Env>
