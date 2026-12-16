// The proposed API of a JavaScript client, as types. Nothing here is
// implemented: it is here so that the code on the site is checked by a
// compiler, and so that what cannot be said in types shows.
//
// A client is three parts. This one is the core: the protocol, the outbox,
// the one rule for applying a change. It is given a database by a package
// for the SQLite the app runs on (`@mofu-sync/sqlocal`), and the app's
// tables by a package for the library they are declared in
// (`@mofu-sync/drizzle`).

import type { Merged } from './merge.ts'

import type { Reference } from './definition.ts'

export type { Definition, Manifest, Reference } from './definition.ts'

/** One synced table as the core sees it, whatever declared it. */
export type TableInfo = {
  name: string
  /** The key's columns, in the key's order. */
  key: string[]
  columns: string[]
  /** The column that holds the name of the sync actor a row belongs to. */
  actor: string
  counters: string[]
  sets: string[]
  maps: string[]
  merged: Record<string, { merge(held: unknown, arriving: unknown): unknown; diff?(current: unknown, confirmed: unknown): unknown }>
  partitionBy?: string
  paged: boolean
  follows?: { table: string; by: string[] }
  existing?: 'keep' | 'replace'
}

/** The app's synced tables, from the library they are declared in. `S` is that library's own type for them. */
export type Tables<S> = { tables: TableInfo[]; readonly schema?: S }

/** What the core needs of the SQLite the app runs on. A package for one gives this. */
export type Database = {
  /** Statements run as one transaction on the database the app writes through. */
  transaction<T>(run: (sql: (query: string, params?: unknown[]) => Promise<Record<string, unknown>[]>) => Promise<T>): Promise<T>
  /** Called after a commit that may have written to Mofu's log, on this connection or another. */
  committed(listener: () => void): () => void
  /** Run by one at a time of those that have the database open: the one that sends and receives. */
  alone(run: () => Promise<void>): Promise<void>
  /** Tell whatever watches the database that these tables were written. Not given where it notices by itself. */
  wrote?(tables: string[]): void
  /** Whether the database will be kept. Not given where nothing can clear it. */
  kept?(): Promise<boolean>
}

/** What the core needs of where a device keeps the bytes of attachments. A package for one gives this (`opfs()`). */
export type Files = {
  write(id: string, file: Blob): Promise<void>
  read(id: string): Promise<Blob | null>
  remove(id: string): Promise<void>
  /** What is kept, with its size and when it was last read: the oldest go first when room is short. */
  list(): Promise<{ id: string; size: number; read: Date }[]>
}

/** The shapes of what this app relays: a presence, and an event. They are types only. */
export type PassedOn<P, E> = { readonly presence?: P; readonly event?: E }
export declare function passedOn<P, E = never>(): PassedOn<P, E>

/** What `mofu()` is given, once, where the app starts. */
export type Options<S, P = never, E = never> = {
  /** The database the app already has open, from the package for the SQLite it runs on. */
  database: Database
  /**
   * Whose the database is: the person signed in, named as the app's Worker names them to the sync actor. The first one it is opened for
   * has it from then on, and opening it for another fails before anything is read. Until someone is signed in there is nobody to
   * sync for: the app uses its database without Mofu, and calls `mofu()` once there is.
   */
  account: string
  /** The app's synced tables, from the package for the library they are declared in. */
  tables: Tables<S>
  /** A library for each format a payload column names (`yjs()`). Opening fails where one is missing. */
  formats?: Merged<any>[]
  /** What is relayed and not stored. Left out, the app relays nothing. */
  passedOn?: PassedOn<P, E>
  /**
   * Where this device keeps the bytes of attachments, and the most room
   * they may take. One the server does not have yet, or that a write still
   * to send references, is never removed to make room. Left out, the app
   * has no attachments.
   */
  attachments?: { files: Files; maxBytes?: number }
  /** Where the app's Worker is. A sync actor's name is added to it. */
  server: string
  /**
   * What the app's Worker knows the person by, asked for before each
   * connection and each request. Left out, a browser sends the cookies it
   * has for `server`, as it does with any request to the app's own site.
   */
  token?(): Promise<string | null>
}

type Row<S, K extends keyof S> = S[K] extends { $inferSelect: infer R } ? R : Record<string, unknown>

/** The outcome of an operation of the app's, where it was not applied: the app is not told of one that was. */
export type OperationOutcome<S> = {
  /** Of this database alone, and never given again: of two that name one row, the greater is of the later write. */
  id: number
  /** The sync actor the row belongs to. */
  actor: string
  /** The table the operation was on. */
  table: keyof S
  /** The row's key, by column. */
  key: Record<string, unknown>
  /** What the operation was. */
  change: 'insert' | 'update' | 'delete'
  /** What it wrote, by column, and for a counter of an update what it added: to write again, or not. Null for a delete. */
  values: Record<string, unknown> | null
  /** The outcome. The row is already as the server has it. */
  outcome:
    | { kind: 'rejected'; reason: string } // the app's check on the server, or a column's resolution
    | { kind: 'gone' } // the row was deleted, or made again, before the change arrived
    | { kind: 'removed' } // no result will come (after a restore, say); whether it was applied is not known
    // Never sent, and it will not be: the sync actor was restored or let go of, the person was let in anew, or the app's
    // sync contract changed what the operation means.
    | { kind: 'reset' }
}

export type Status =
  | 'offline' // not connected; changes are kept and sent later
  | 'syncing' // connected, with changes still to send or to receive
  | 'synced' // nothing to send, and everything received
  | 'incompatible' // the server does not take this app's sync contract: the app must be updated, or the server is mid-deploy. Changes are kept, and Mofu tries again
  // These three the server has said. Nothing is tried again until the app calls `connect()`: the rows, the changes and the files are kept
  | 'unauthenticated' // nobody is signed in at the server, or another than the database's account
  | 'refused' // the person may not connect to this sync actor
  | 'ended' // the sync actor is no more
  // The database was set back to an earlier state, or may not be the only one with its client id: the server has
  // applied changes it never sent. Nothing is sent or received, for any sync actor, until the app calls `startAsNewClient()`
  | 'clientUnconfirmed'

/**
 * Rows of a partition that this device holds with none missing between them: those whose `arrival` is greater than `after`,
 * and no greater than `through`.
 */
export type HeldRange = {
  /** 0 where the first row of all is held: there is nothing older to ask for. */
  after: number
  /** Null where the newest row is held: new rows join this range as they come. */
  through: number | null
}

/** One partition of a table, in one sync actor: a channel's messages. What asks for a page comes back with the range it is then in. */
export type Partition = {
  /** Take the newest page, or every row where the table is not paged, and every new row from now on. Offline it waits; what is wanted is kept. */
  want(): Promise<HeldRange | undefined>
  /** Take the page before a range, and without one the page before the newest rows held now. Asked twice before it has come, it is the same page. Offline it waits. */
  older(range?: HeldRange): Promise<HeldRange | undefined>
  /** Take the page after a range. Where it meets the next one the two are one. */
  newer(range: HeldRange): Promise<HeldRange | undefined>
  /** Take a page on each side of an arrival, and the newest page as `want` does: where someone stopped reading, say. */
  around(arrival: number): Promise<HeldRange | undefined>
  /**
   * What is held, the oldest first. Between one range and the next there may be rows this device does not have. The listener is
   * called now and on each change; the function returned stops it.
   */
  ranges(listener: (ranges: HeldRange[]) => void): () => void
  /**
   * Stop receiving it, and remove its rows from this device, those brought in by `fetch` too. What was written to them is
   * still sent. What waits for a page comes back with no range. A table that is not
   * partitioned cannot be let go of.
   */
  letGo(): Promise<void>
}

/**
 * Where one connection is and what it is doing, for as long as it is
 * connected. Not stored, and not promised to arrive.
 */
export type Presence<P> = {
  /** Say it. It replaces what was said before, and is gone when this connection closes. */
  set(value: P): void
  /** Everyone else connected to this sync actor, as last heard. Who each is, is the server's word. */
  others(listener: (others: { identity: string; value: P }[]) => void): () => void
}

/** Something said once to whoever is connected now. Not stored, and not promised to arrive. */
export type Broadcast<E> = {
  /** Say it. A device that is offline does not say it later. */
  send(event: E): void
  /** `from` is the server's word for who sent it, or null where the app's server did. */
  on(listener: (event: E, from: string | null) => void): () => void
}

/** Where the bytes of a reference are, for this device. */
export type AttachmentLocation =
  | { at: 'device'; file: Blob } // here, and whole
  | { at: 'server'; url: string } // on the server, at a URL that does not change. Each request says who is asking
  | { at: 'pending' } // the device that made it has not sent its bytes yet
  | { at: 'nowhere' } // released, or not this person's to read

/** An attachment this device made, on its way to the server. */
export type Upload = {
  /** The attachment id. */
  id: string
  size: number
  /** The bytes storage has taken. */
  sent: number
  /** The server will not take it. The write that references it comes back *rejected*. */
  refused?: 'too large' | 'taken'
}

/** The attachments of one sync actor. An attachment belongs to the actor it was made for. */
export type Attachments = {
  /**
   * Make an attachment from a file. The file is copied into this device's
   * store, and sending begins when there is a connection. What
   * comes back is written into a row like any value. The row does not wait
   * for the bytes, nor the bytes for the row. Fails where the file is
   * empty, or this device has no room for it.
   */
  create<A = undefined>(file: Blob, about?: { name?: string; type?: string; app?: A }): Promise<Reference<A>>
  /**
   * Where the bytes are, from now on. No bytes are fetched. The listener is
   * called once it is known, on each change (the bytes reached the server,
   * or were brought to this device), and again when the device is back
   * online, so what failed meanwhile can be tried again. The function
   * returned stops it.
   */
  location(reference: Reference<unknown>, listener: (location: AttachmentLocation) => void): () => void
  /** Bring the bytes to this device, and keep them while there is room. */
  download(reference: Reference<unknown>): Promise<Blob>
  /** The attachments on their way. The listener is called now and on each change; the function returned stops it. */
  uploads(listener: (uploads: Upload[]) => void): () => void
}

/** The database is another account's. Nothing was read or changed. */
export declare class AnotherAccountError extends Error {}

/** Letting go of a sync actor would lose what only this device has. Nothing was changed. */
export declare class PendingChangesError extends Error {
  /** A change the actor has not answered, sent or not. `waitForPendingWrites` waits for it. */
  readonly writes: boolean
  /** A file the server is not known to have: on its way, or refused, for which no wait helps. `uploads` says which. */
  readonly uploads: boolean
}

/** One sync actor, as this device has it. */
export type Actor<S, P = never, E = never> = {
  /**
   * Hold it, and stay connected to it: its rows arrive in the app's tables,
   * and what the app writes there is sent. Connects again by itself after a
   * connection is lost. It does not wait to be connected: `status` says.
   */
  connect(): Promise<void>
  /** Disconnect, and stay so. Its rows stay, and what the app writes to them is recorded, and sent once connected again. */
  disconnect(): Promise<void>
  /**
   * Stop holding it. Its rows and files are removed from this device; nothing
   * is deleted on the server. Where that would lose something, it fails with
   * `PendingChangesError` and changes nothing. With `discard` it goes on:
   * the changes come through `outcomes`, `reset` where they were never sent and
   * `removed` where they were and may have been applied, and the files are gone.
   */
  letGo(options?: { discard?: boolean }): Promise<void>
  /** Bytes kept outside the rows: photos, videos, documents. */
  attachments: Attachments
  /** Where each connection is, as last said. */
  presence: Presence<P>
  /** Things said once to whoever is connected. */
  broadcast: Broadcast<E>
  /**
   * Wait until the actor has answered everything written on this device up to the call. What is written after
   * is not waited for. Answered is not accepted: what was refused comes through `outcomes`. It sends
   * nothing that would not be sent without it: where the device is not connected it waits, until `signal`
   * ends the wait and it throws. Bytes of files are not waited for (`uploads`).
   */
  waitForPendingWrites(options?: { signal?: AbortSignal }): Promise<void>
  /** Where this device stands with the actor. The listener is called now and on each change; the function returned stops it. */
  status(listener: (status: Status) => void): () => void
  /** One partition of a table. The value is left out where the table is held by the page and is not partitioned. */
  partition<K extends keyof S>(table: K, value?: string | number): Partition
  /** Rows by their keys, brought in over the socket and held from then on. A key of no row is passed over. Offline it waits. */
  fetch<K extends keyof S>(table: K, keys: Partial<Row<S, K>>[]): Promise<void>
}

/** What `mofu()` gives back. */
export type Mofu<S, P = never, E = never> = {
  /** A sync actor, by its name. This alone connects to nothing and stores nothing. */
  actor(name: string): Actor<S, P, E>
  /**
   * The outcomes of operations that were not applied, one at a time. The rows are already as the server has them. Each is
   * kept in the database until the listener has returned, or the promise it returned has ended well: where the app is closed before, it
   * is told again. So what the listener writes should be the same written twice. Of several tabs, the one that sends is told.
   */
  outcomes(listener: (outcome: OperationOutcome<S>) => unknown): () => void
  /**
   * The sync actors this device has something for that they may not have, by name, those not connected too: a change of the app's they
   * have not answered, of a row deleted or let go of as well, or a file not known to be stored (`uploads`). It is what `letGo` fails on.
   * The listener is called now and on each change; the function returned stops it. Empty, nothing is lost by signing out.
   */
  pending(listener: (actors: string[]) => void): () => void
  /**
   * Go on as a new client, where the status is `clientUnconfirmed`. The
   * database takes a new client id, and every sync actor it holds is reset:
   * what was not confirmed leaves the outbox and comes through `outcomes` as
   * removed, since the database as it was may have sent it. Rows are kept,
   * and each actor is then taken whole.
   */
  startAsNewClient(): Promise<void>
  /** A migration that drops a column, or rebuilds or drops a synced table. What it writes is not sent. */
  migrate(migration: () => Promise<void>): Promise<void>
  /** Whether the browser has promised to keep the database (`navigator.storage.persist()`). */
  kept(): Promise<boolean>
}

/**
 * The database is the app's own, already open and migrated. Mofu's tables
 * and triggers are made to match the app's tables here.
 */
export declare function mofu<S, P = never, E = never>(options: Options<S, P, E>): Promise<Mofu<S, P, E>>
