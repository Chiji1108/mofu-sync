// The proposed API of the server, as types. Nothing here is implemented:
// it is here so that the code on the site is checked by a compiler, and so
// that what cannot be said in types shows.

import { DurableObject } from 'cloudflare:workers'
import type { InferInsertModel, InferSelectModel, SQL } from 'drizzle-orm'
import type { DrizzleSqliteDODatabase } from 'drizzle-orm/durable-sqlite'
import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core'
import type { Definition, Manifest } from './definition.ts'
import type { Defined, Rejected, Schema } from '@mofu-sync/drizzle'

export { reject, type Rejected, type Schema } from '@mofu-sync/drizzle'
export { custom, type Merged, type Payload } from './merge.ts'
export type { Definition, Manifest } from './definition.ts'

declare const brand: unique symbol

export type Row<T extends SQLiteTable> = InferSelectModel<T>
type Col<T extends SQLiteTable> = keyof Row<T> & string
/** Columns that may be counters: numbers that are never null. */
type CounterCol<T extends SQLiteTable> = { [C in Col<T>]: Row<T>[C] extends number ? C : never }[Col<T>]

// ------------------------------------------------------------ database

/**
 * The sync actor's own database: for reading anything, and for writing the tables that are not synced. One that is synced is
 * written with `this.mofu`, or no device would hear of it. `K` names those that are.
 */
export type Db<S extends Schema, K extends keyof S = never> = Pick<DrizzleSqliteDODatabase<S>, 'select' | 'query'> & {
  insert<T extends SQLiteTable>(table: Own<T, S, K>): ReturnType<typeof insertOf<T>>
  update<T extends SQLiteTable>(table: Own<T, S, K>): ReturnType<typeof updateOf<T>>
  delete<T extends SQLiteTable>(table: Own<T, S, K>): ReturnType<typeof deleteOf<T>>
}
type Own<T, S, K extends keyof S> = T extends S[K] ? { 'this table is synced': 'write it with this.mofu' } : T
declare const whole: DrizzleSqliteDODatabase<Schema>
declare function insertOf<T extends SQLiteTable>(table: T): ReturnType<typeof whole.insert<T>>
declare function updateOf<T extends SQLiteTable>(table: T): ReturnType<typeof whole.update<T>>
declare function deleteOf<T extends SQLiteTable>(table: T): ReturnType<typeof whole.delete<T>>

// ------------------------------------------------- what only it decides

/** What an identity may do, or null for nothing. */
export type Access = 'read' | 'write' | null

export type Members = { readonly [brand]: 'members' }
/**
 * Whoever has a row in this table may connect and write, for as long as it is there. The table is a synced one, and the column
 * holds an identity. A row deleted ends that person's connections, before anything more is sent to them. One
 * who is let in again by a new row is a new member: what their device had not sent is handed back to the app there, and not sent.
 */
export declare function memberOf<C extends SQLiteColumn & { _: { data: string } }>(identity: C): Members

/** One change of a device's, as the app's check is given it: each column's writes have been resolved. */
export type Write<T extends SQLiteTable> = {
  /** Who is writing: the socket's identity. */
  identity: string
  /** The row as the actor holds it now. Null for an insert, unless it meets a row another device made. */
  before: Row<T> | null
  /** The row as it would be once written. Null for a delete. */
  after: Row<T> | null
  /** What the device sent: the columns it set, and how much it added to each counter. */
  changed: { values: Partial<Row<T>>; added: Partial<Record<CounterCol<T>, number>> }
}

/** Whom a row is sent to, said where it is made: everyone but some, or some only. With neither, everyone. */
export type Visibility = { hiddenFrom?: string[]; visibleTo?: undefined } | { visibleTo: string[]; hiddenFrom?: undefined }

/**
 * What a check answers. Nothing accepts the change as it is. `values` sets
 * columns the change carries. A row's visibility is said only where the
 * row is made. The writer must be among those the row is sent to: a check that
 * leaves the writer out is refused, and Mofu does not add them.
 */
export type Answer<T extends SQLiteTable> = void | Rejected | ({ values?: Partial<Row<T>> } & Visibility)

/** What `mofu()` is given in a Durable Object. */
export type Options<S extends Schema, K extends keyof S> = {
  /** What this actor and its devices agree on: the tables that are synced, and how. */
  definition: Defined<S, K>
  /** Manifests of earlier builds of the app that may still connect. A device on any other is told to update. */
  alsoAccept?: Manifest[]
  /** The app's own migrations, run before the actor takes anything. */
  migrate?(db: DrizzleSqliteDODatabase<S>): Promise<void>
  /**
   * Who may connect, and who may write: the rows of a table of members, or a function of the app's. The function is asked when a
   * device connects, before anything it says is acted on, when the actor starts, of whoever stayed connected, and at `recheckAccess`.
   */
  connect: Members | ((identity: string, db: Db<S, K>) => Access)
  /**
   * Who may write each synced table. Every one of them is named. `anyone` is whoever may write to the actor; `server` is no
   * device; a function is the app's check on each change, in the transaction that would apply it.
   */
  write: { [T in K]: 'anyone' | 'server' | ((write: Write<S[T]>, db: Db<S, K>) => Answer<S[T]>) }
  /**
   * What devices relay through this actor and it does not store. Nothing
   * accepts; `hiddenFrom` names who is not sent it. Left out, any identity
   * that may connect may say anything to all the others.
   */
  relay?: {
    presence?(identity: string, value: unknown, db: Db<S, K>): void | Rejected | { hiddenFrom: string[] }
    broadcast?(identity: string, event: unknown, db: Db<S, K>): void | Rejected | { hiddenFrom: string[] }
  }
  /**
   * Called as the last part of every transaction that changed synced tables, the
   * app's own writes and those of devices alike; several times where it
   * changed more than 1 MB. What it writes to the actor's database is
   * kept with the change. Where it throws, that is undone and the change stands:
   * what it was to be told is kept in the event log, and it is called again later, in order,
   * each time in a transaction of its own. The devices hear once the transaction has
   * committed. What it begins outside the actor is the app's to make sure of.
   */
  onChange?(changes: { version: number; changes: RowChange<S, K>[] }): void | undefined
  /**
   * The bucket the bytes of attachments are kept in, and the largest one taken. The Worker writes to it and reads from it, and
   * no one else needs to: it has no public address, no CORS rules and no API token. Left out, the actor takes
   * no attachment, and a reference in a row is refused.
   */
  attachments?: { bucket: R2Bucket; maxBytes: number }
  /**
   * A stream the actor's rows are told to, for whatever is to follow them outside it. Left out, the actor needs nothing but
   * itself. `tables` names those that are told, each whole or without some columns: large ones, or ones nobody
   * outside is to see. A table that has a parent is named with it. Where an actor starts with another choice than
   * before, it tells everything again. What is told is what rows have come to, not each change. Where the stream
   * cannot be reached nothing is kept for it, and the rows are told as they are once it can.
   */
  downstream?: { stream: Stream; tables: { [T in K]?: true | { without: Col<S[T]>[] } } }
}

/** One row as it changed: the whole row; and for an update what the columns that were set held before. */
export type RowChange<S extends Schema, K extends keyof S> = {
  [T in K]:
    | { table: T; kind: 'insert'; row: Row<S[T]> }
    | { table: T; kind: 'update'; row: Row<S[T]>; was: Partial<Row<S[T]>> }
    | { table: T; kind: 'delete'; row: Row<S[T]> }
}[K]

/**
 * What one transaction changed, or a part of one that changed more than 1 MB, of the actor this definition is of (`typeof workspace`).
 * Versions are one actor's, and say nothing beside another's.
 */
export type Changes<D> = D extends Defined<infer S, infer K> ? { version: number; changes: RowChange<S, K>[] } : never

// --------------------------------------------------------------- actor

type Amount = { readonly [brand]: 'amount' }
/** Of a counter in an `update` of the server's own: add to it, whatever it holds. */
export declare const add: (amount: number) => Amount

/** What `mofu()` gives back in a Durable Object. */
export type Mofu<S extends Schema, K extends keyof S> = {
  db: Db<S, K>
  /**
   * The app's own writes. Each is given a version and relayed like a device's.
   * No check is asked, so whom a new row is sent to is said here: nothing said,
   * it is everyone.
   */
  insert<T extends S[K]>(table: T, row: InferInsertModel<T>, visibility?: Visibility): void
  /** Set columns of a row, named by its key's columns, and add to its counters (`add(1)`). */
  update<T extends S[K]>(table: T, key: Partial<Row<T>>, values: { [C in Col<T>]?: Row<T>[C] | (Row<T>[C] extends number ? Amount : never) }): void
  /**
   * Begin columns of a row again: each holds the value given, and a write a device made before this
   * no longer reaches it, whatever the column's strategy.
   */
  reset<T extends S[K]>(table: T, key: Partial<Row<T>>, values: Partial<Row<T>>): void
  /** Delete a row, named by its key's columns. */
  delete<T extends S[K]>(table: T, key: Partial<Row<T>>): void
  /**
   * Several writes of the app's as one transaction: where `writes` throws, none is
   * kept. It is synchronous. An async function is refused by the type, and where
   * one is given all the same this throws and does not begin it. One that only gives back
   * a promise is undone, but what it began goes on, outside the transaction. One inside another is a
   * part of it, and is kept or not as the outer one is.
   */
  transaction(writes: () => void | undefined): void
  /**
   * Say that what an identity may do has changed, where `connect` is a function. It is asked again for each of their connections, and one
   * that may not stay is told so and closed. Said in the transaction that makes the change, it is done where that commits and only
   * there, before anything more is sent. `memberOf` needs none of it.
   */
  recheckAccess(identity: string): void
  /** Say something once to whoever is connected now. It is not stored. */
  broadcast(event: unknown): void
}

export declare function mofu<S extends Schema, K extends keyof S>(ctx: DurableObjectState, options: Options<S, K>): Mofu<S, K>

/**
 * A Durable Object that is a sync actor. The app's class extends it, and says what it is in `mofu = mofu(this.ctx, …)`. Where the
 * app has an alarm of its own, it calls `super.alarm()` first.
 */
export declare abstract class SyncActor<Env = unknown> extends DurableObject<Env> {
  protected abstract mofu: { transaction: unknown }
  fetch(request: Request): Promise<Response>
  webSocketMessage(ws: WebSocket, message: ArrayBuffer | string): void
  webSocketClose(ws: WebSocket): void
  /** It does what is due of Mofu's and sets the alarm for what is next, where none is set or only a later one. It does not throw. */
  alarm(): Promise<void>
  /**
   * Tell of every row again, as at first. `projection()` asks for it. It returns at once: the telling is
   * the alarm's, goes on beside the sync however many rows there are, and is begun anew where it is asked for again.
   * Without `downstream` it does nothing.
   */
  republish(): void
  /**
   * End this actor, for good. Every device is told that it is deleted, whatever is downstream is told that nothing is left,
   * and then what it stored is deleted but for the mark that it ended: so an actor of this name does not begin again.
   * It returns once the mark is stored; the rest is the alarm's, and is tried until it is done.
   */
  destroy(): void
}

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
 * out. Of a row that has a parent, the parent must be too. It is what
 * decides what a device is sent, and it never changes for a row. It says
 * nothing of whether the identity may connect to the actor, which the app asks
 * itself, nor of whether a device holds the row now. For tables that are synced.
 */
export declare function isVisibleTo(table: SQLiteTable, identity: string): SQL<boolean>

// -------------------------------------------------------------- worker

/**
 * Send a device's request on to its sync actor, and tell the actor who is
 * asking. The address ends in `/<kind>/<id>`, as `server` of the client has it begin: `/sync/workspace/3f9c`.
 *
 * A request for an attachment is answered here, in the Worker: the actor
 * says whether this identity may, and the bytes go between the device and
 * `bucket` without passing through the actor.
 */
export declare function routeSync(
  request: Request,
  to: {
    /** The namespace of each kind of actor, by the name its definition has. */
    actors: Record<string, DurableObjectNamespace<any>>
    /** Who is asking, from whatever sign-in the app has. Null where nobody is signed in: the device is told so, and the actor is not woken. */
    identity: string | null
    /** The bucket the actors were given. */
    bucket?: R2Bucket
    /** Sites but this one whose pages may connect. A page of any other is refused. */
    origins?: string[]
  },
): Promise<Response>

/** A stream of K2. It has no type in workers-types yet. */
export type Stream = { readonly [brand]: 'stream' }
