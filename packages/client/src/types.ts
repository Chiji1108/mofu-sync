// What an app sees of the client, as types: its definitions and its own tables say what may be asked of what.

import type { Definition, Reference } from '@mofu-sync/definition'
import type { Merged } from '@mofu-sync/definition/merge'
import type { Run, Transactions } from './device.ts'

/**
 * A value that changes: what it is now, and a call on each change. It is
 * what React's `useSyncExternalStore` takes. An actor's `connection` and
 * `pending` are right whenever they are read. What is read from the database or
 * heard from others, such as a partition's `status` and `ranges`, follows the
 * changes while someone has subscribed or holds it.
 */
export type Live<T> = {
  readonly current: T
  /** The function returned stops it. */
  subscribe(changed: () => void): () => void
}

// ------------------------------------------------------------- tables

/** What is read of a generated table's type. */
export type Table = { readonly $inferSelect: object; readonly _: { readonly name: string; readonly columns: object } }
type TableIn<D extends Definition> = D['manifest']['tables'][number]
type SyncedName<D extends Definition> = TableIn<D>['name']
type DefinitionOf<D extends Definition, T extends Table> = Extract<TableIn<D>, { readonly name: T['_']['name'] }>
type ActorColumn<D extends Definition> = D['manifest']['actor']

/** Says where the app's tables do not fit the definitions: the columns by name, with the one for the sync actor. */
type Fits<S, D extends Definition> = {
  [K in keyof S]: string extends SyncedName<D>
    ? S[K] // a definition read as data, whose tables the compiler does not know
    : S[K] extends Table
      ? S[K]['_']['name'] extends SyncedName<D>
        ? [Misfit<S[K], Holding<D, S[K]['_']['name']>>] extends [never]
          ? S[K]
          : { 'does not fit the definition': Misfit<S[K], Holding<D, S[K]['_']['name']>> }
        : S[K]
      : S[K]
}
type Holding<D extends Definition, N> = D extends Definition ? (N extends SyncedName<D> ? D : never) : never
type Misfit<T extends Table, D extends Definition> = Differ<
  keyof T['_']['columns'],
  DefinitionOf<D, T>['columns'][number]['name'] | ActorColumn<D>
>
type Differ<A, B> = Exclude<A, B> | Exclude<B, A>

// ------------------------------------------------------ what it sits on

/** What the core needs of the SQLite the app runs on. A package for one gives this. */
export type Database<X = unknown> = Transactions<X> & {
  /**
   * Called after a commit that may have written to the outbox or to what the device says it holds (`mofu_partitions`, `mofu_asked`,
   * `mofu_outcomes`), on this connection or another, and after the app's own queries were told of it: what is said of rows is said
   * no sooner than they are shown.
   */
  committed(listener: () => void): () => void
  /** True only for work originating inside this connection's active callback.
   * A busy connection alone is insufficient: independent callers may queue. */
  inTransactionCallback?(): boolean
  /** An optional read snapshot that can coexist with WAL writers. */
  readTransaction?: Transactions<X>['transaction']
  /** Standalone SQLite image taken at a committed snapshot, if supported. */
  export?(): Promise<Uint8Array<ArrayBuffer>>
  /** Optional fine-grained notifications for local ORM queries. */
  observe?(tables: string[], changed: () => void): () => void
  /** For drivers with table notifications, discover dependencies outside
   * the installed schema in a raw SELECT. Include tables read by indexes. */
  readTables?(sql: Run, query: string): Promise<string[]>
  /** Run by one at a time of those that have the database open: the one that sends and receives. It ends when the promise it gives does. */
  alone(run: () => Promise<void>): Promise<void>
  /** What those that have the database open say to one another. One that has it to itself needs none. */
  tabs?: Tabs
}
/**
 * What is held is known of the tabs that are open, and is never written down: one that is closed, or is killed, holds nothing from
 * then on, and nobody has to find that out and put it right.
 */
export type Tabs = {
  /** Holds a name until the function it gives is called, or this tab is no more. */
  hold(name: string): () => void
  /** The names held by any tab, this one too. */
  held(): Promise<Set<string>>
  /** Says something to every tab, this one too. */
  say(what: object): void
  listen(listener: (what: any) => void): () => void
}

/** What the core needs of where a device keeps the bytes of attachments. A package for one gives this (`opfs()`). */
export type Files = {
  /** The most room they may take. */
  readonly maxBytes?: number
  write(id: string, file: Blob): Promise<void>
  read(id: string): Promise<Blob | null>
  remove(id: string): Promise<void>
  /** What is kept, with its size and when it was last read: the oldest go first when room is short. */
  list(): Promise<{ id: string; size: number; read: Date }[]>
}

/** What `mofu()` is given, once, where the app starts. */
export type Options<S, D extends readonly Definition[], X = unknown> = {
  /** The database the app already has open, from the package for the SQLite it runs on. */
  database: Database<X>
  /**
   * The app's own migrations, run before anything else. Where the app's tables are not as this database was last opened with, Mofu's
   * triggers are off meanwhile, and what is written is not sent. Left out, the database is migrated already.
   */
  migrate?(): Promise<unknown>
  /**
   * Whose the database is: the person signed in, as the server's `identity` names them. The first one it is opened for
   * has it from then on, and opening it for another fails before anything is read.
   */
  identity: string
  /**
   * The app's tables. Each that a definition names has one column more, named as the definition's actor is: whose row it is. Where
   * it is null the row is on this device alone. Setting it, once this has returned, makes the row an insert as any other.
   */
  schema: S & Fits<S, D[number]>
  /** What `mofu generate` wrote for this app. */
  definitions: D
  /** The HTTPS base URL of `routeSync`, or a relative browser path. HTTP is for loopback tests only. */
  server: string
  /** Use a WebSocket for live updates and presence. By default all sync uses HTTP POST. */
  realtime?: boolean
  /** How often to refresh a held actor over HTTP, in milliseconds. Defaults to 30 seconds.
   * Set to false to refresh only on hold, retry, writes and explicit page requests. */
  pollInterval?: number | false
  /**
   * What the app's Worker knows the person by, asked for before each
   * connection. Null where nobody is signed in: the actor is then
   * `unauthenticated`, and nothing is sent. Left out, a browser sends the cookies it
   * has for `server`, as it does with any request to the app's own site.
   */
  token?(): Promise<string | null>
  /** A library for each format a payload column names (`yjs()`). Opening fails where one is missing. */
  formats?: Merged[]
  /** Where this device keeps the bytes of attachments. Left out, the app has no attachments. */
  attachments?: Files
  /** How many days a partition that nothing holds stays on this device. Left out, 7. */
  keepDays?: number
}

// -------------------------------------------------------------- states

/**
 * Whether what is asked of is on this device.
 * `ready`: it is, whatever the connection, and no rows means that there are none.
 * `loading`: it is not yet, and is coming.
 * `unavailable`: it is not, and cannot come now; the actor's `connection` says why.
 */
export type Status = 'loading' | 'ready' | 'unavailable'

/**
 * Why Mofu stopped trying by itself. Except at `removed`, the rows, changes
 * and files are kept. After fixing the cause, call `retry()` or `sync()`.
 */
export type Stopped =
  | 'unauthenticated' // nobody is signed in at the server, or another than this database's
  | 'noAccess' // the person may not connect to this sync actor
  | 'deleted' // the sync actor is no more
  | 'localConflict' // SQLite rejected an incoming change. Resolve the local constraint before retrying.
  | 'removed' // the app took it off this device, in this tab or another

/** How this device stands with a sync actor. */
export type Connection =
  | 'connecting' // not tried yet, or being tried
  | 'offline' // not connected; changes are kept and sent later. Mofu tries again
  | 'syncing' // connected, with changes still to send or to receive
  | 'synced' // nothing to send, and everything received
  | 'incompatible' // the server does not take this app's sync contract: the app must be updated, or the server is mid-deploy. Changes are kept, and Mofu tries again
  | Stopped

/** Ends a wait, and nothing else. */
export type Waiting = { signal?: AbortSignal }

// ---------------------------------------------------------- partitions

/**
 * Rows of a partition that this device has with none missing between them: those whose `arrival` is greater than `after`,
 * and no greater than `through`.
 */
export type HeldRange = {
  after: number
  /** Null where the newest row is held: new rows join this range as they come. */
  through: number | null
  hasOlder: boolean
  hasNewer: boolean
}

/**
 * One partition of a table, in one sync actor: a channel's messages. Naming
 * it does nothing.
 *
 * Each `load…` ends once the rows are in the app's table, and holds the
 * partition until then, so it needs no `hold` of the app's. Where what it
 * asks for is here already, it ends at once, connected or not. While Mofu
 * itself goes on trying (`connecting`, `offline`, `incompatible`) it waits, until
 * `signal` ends the wait. Where Mofu has stopped trying it rejects with
 * `UnavailableError`. None of them needs `this`.
 */
export type Partition = {
  /**
   * Keep it on this device and up to date, and its actor connected, until
   * the function returned is called. There is nothing to wait for: `status`
   * says. Held twice, it is held until both are let go of. Its rows then stay a
   * while, and are removed once nothing has held it for `keepDays`.
   */
  hold: () => () => void
  status: Live<Status>
  /** What is here, the oldest first. Between one range and the next there may be rows this device does not have. */
  ranges: Live<HeldRange[]>
  /** The newest page, or every row where the table is not paged. */
  loadNewest: (options?: Waiting) => Promise<void>
  /** The page before `range`, or before the newest rows held where none is named. Asked twice before it has come, it is the same page. */
  loadOlder: (options?: { range?: HeldRange } & Waiting) => Promise<void>
  /** The page after `range`. Where it meets the next one the two are one. */
  loadNewer: (range: HeldRange, options?: Waiting) => Promise<void>
  /** A page on each side of an `arrival`, and the newest page: where someone stopped reading, say. */
  loadAround: (arrival: number, options?: Waiting) => Promise<void>
}

/** A table that is partitioned or held by the page, and which partition of it. */
export type PartitionOf<D extends Definition, T extends Table> =
  string extends SyncedName<D>
    ? [table: T, value?: string | number]
    : [
        table: [DefinitionOf<D, T>] extends [never]
          ? never
          : DefinitionOf<D, T> extends { readonly partitionBy: string } | { readonly paged: true }
            ? T
            : { 'held whole, or not of this actor': T['_']['name'] },
        ...value: DefinitionOf<D, T> extends { readonly partitionBy: infer K extends string }
          ? [value: K extends keyof T['$inferSelect'] ? T['$inferSelect'][K] & (string | number) : string | number]
          : [],
      ]

// --------------------------------------------- what is not in a table

/** Where the bytes of a reference are, for this device. */
export type AttachmentLocation =
  | { at: 'device'; file: Blob } // here, and whole
  | { at: 'server'; url: string } // on the server, at a URL that does not change. Each request says who is asking
  | { at: 'pending' } // the device that made it has not sent its bytes yet
  | { at: 'unavailable' } // released, or not this person's to read

/** An attachment this device made, on its way to the server. */
export type Upload = {
  /** The attachment id. */
  id: string
  size: number
  /** The bytes storage has taken. */
  sent: number
  /** The server will not take it. The write that references it comes back rejected. */
  rejected?: 'tooLarge' | 'idTaken'
}

/** The attachments of one sync actor. An attachment belongs to the actor it was made for. */
export type Attachments = {
  /**
   * Make an attachment from a file. It is copied into this device's store,
   * and sending begins when there is a connection. What comes back is
   * written into a row like any value. `name` and the type are the file's own
   * where nothing is said. `meta` is the app's: a width, a duration. Fails where
   * the file is empty, or this device has no room for it.
   */
  create<A = undefined>(file: Blob, options?: { name?: string; meta?: A }): Promise<Reference<A>>
  /** Where the bytes are. Undefined until it is known. No bytes are fetched. */
  location(reference: Reference<any>): Live<AttachmentLocation | undefined>
  /** Bring the bytes to this device, and keep them while there is room. It waits, and rejects, as `load…` does. */
  download(reference: Reference<any>, options?: Waiting): Promise<Blob>
  /** The attachments on their way. */
  uploads: Live<Upload[]>
}

// --------------------------------------------------------------- actor

/** One sync actor, as this device has it. Naming it connects to nothing and stores nothing. */
export type Actor<D extends Definition, X = unknown> = {
  readonly id: string
  /**
   * Stay connected to it, until the function returned is called: its rows
   * arrive in the app's tables, and what the app writes there is sent. What
   * was written and not yet answered is sent whether anyone holds it or not.
   * Once no one does, the rows stay.
   */
  hold: () => () => void
  /**
   * Try again now: where Mofu has stopped, or rather than wait for its next try.
   * Changes still to send are sent if the server lets the person in.
   */
  retry: () => void
  /** Refresh and wait for the writes pending at entry. An AbortSignal can bound offline waits. */
  sync(options?: Waiting): Promise<void>
  /** Of the tables that are held whole. */
  status: Live<Status>
  connection: Live<Connection>
  /** One partition of a table. The value is left out where the table is held by the page and is not partitioned. */
  partition<T extends Table>(...of: PartitionOf<D, T>): Partition
  /** Rows by their keys, brought in and kept as the rows of their partition are. A key of no row is passed over. It waits, and rejects, as `load…` does. */
  loadRows<T extends Table>(
    table: T['_']['name'] extends SyncedName<D> ? T : never,
    keys: { [C in DefinitionOf<D, T>['key'][number] & keyof T['$inferSelect']]: T['$inferSelect'][C] }[],
    options?: Waiting,
  ): Promise<void>
  /**
   * Wait until the actor has answered everything written on this device up to the call. Answered is not accepted: what was
   * refused comes through `onFailedChange`. It sends nothing that would not be sent without it. Bytes of files are not waited for
   * (`uploads`). It waits, and rejects, as `load…` does.
   */
  waitForPendingWrites(options?: Waiting): Promise<void>
  /**
   * One transaction of the app's whose writes to this sync actor are applied all or none: where the actor does not apply one of
   * them, it applies none, and each comes through `onFailedChange`. `tx` is the transaction as the package for the app's SQLite
   * gives it, and the app reads and writes through it: a query made of this database otherwise, a read as a write, waits until
   * `body` has ended, so a `body` that waits for one never ends. A write
   * that could not be kept with the others fails, and the transaction with it: one to a row of another sync actor, one of a
   * document (a merging column), and one that takes its operations over 1,000,000 bytes together. Where `body` throws, nothing is
   * written. Not to be called inside another: a transaction inside another waits for it, as with the app's SQLite itself.
   */
  atomic<T>(body: (tx: X) => Promise<T>): Promise<T>
  /**
   * Remove its rows and files from this device, in every tab. Nothing is deleted on the server. Where that would lose something, it
   * fails with `PendingChangesError` and changes nothing. With `discardChanges` it goes on: the changes come through
   * `onFailedChange`, `notSent` where they were never sent and `unknown` where they may have been applied, and the files are gone.
   * What still holds the actor sees `connection` as `removed`. It comes back at `retry()`, or when it is
   * held again after everything had let go of it: a screen that follows another at once does not bring it back.
   */
  removeFromDevice(options?: { discardChanges?: boolean }): Promise<void>
  /** Where each connection is and what it is doing, for as long as it is connected. Not stored, and not promised to arrive. */
  presence<P>(): {
    /** Say it. It replaces what was said before, and is gone when this connection closes. */
    set(value: P): void
    /** Everyone else connected to this sync actor, as last heard. Who each is, is the server's word. */
    others: Live<{ identity: string; value: P }[]>
  }
  /** Something said once to whoever is connected now. Not stored, and not promised to arrive. */
  broadcast<E>(): {
    /** Say it. A device that is offline does not say it later. */
    send(event: E): void
    /** `from` is the server's word for who sent it, or null where the app's server did. The function returned stops it. */
    subscribe(listener: (event: E, from: string | null) => void): () => void
  }
  /** Bytes kept outside the rows: photos, videos, documents. */
  attachments: Attachments
}

// ---------------------------------------------------------------- mofu

/** A change the server did not apply. The row is already as the server has it. */
export type FailedChange<S> = {
  [K in keyof S]: S[K] extends Table
    ? {
        /** Of this database alone, and never given again: of two that name one row, the greater is of the later write. */
        id: number
        actor: { kind: string; id: string }
        table: K
        key: Partial<S[K]['$inferSelect']>
        failure: Failure
      } & (
        | { change: 'insert'; values: S[K]['$inferSelect'] }
        /** Of a counter, what was added. */
        | { change: 'update'; values: Partial<S[K]['$inferSelect']> }
        | { change: 'delete'; values: null }
      )
    : never
}[keyof S]

export type Failure =
  | { kind: 'rejected'; reason: string } // by the app's check on the server, or a column's resolution
  | { kind: 'rowDeleted' } // the row was deleted, or made again, before the change arrived
  | { kind: 'unknown' } // no answer will come (after a restore, say): it may have been applied
  // It was not applied, and will not be: the sync actor was restored or removed from this device, the person was let in anew, or
  // the app's sync contract changed what the operation means.
  | { kind: 'notSent' }

/** What `mofu()` gives back. */
export type Mofu<S, D extends readonly Definition[], X = unknown> = {
  /** The sync actor of this kind and this id. */
  /** Cancel connections and release this client's resources. */
  close(): void
  actor<K extends D[number]>(definition: K, id: string): Actor<K, X>
  /**
   * The changes the server did not apply, one at a time. The listener runs in one transaction with the forgetting of the
   * change, and writes through `tx`, the transaction as the package for the app's SQLite gives it: what it writes is kept
   * if and only if the app is not told of that change again. Where it throws, or the app is closed before it has ended,
   * nothing of it is written and the change is told again. A query made of this database otherwise, a read as a write,
   * waits until the listener has ended, so a listener that waits for one never ends. What it does outside the database,
   * such as showing a notice, may be done twice. Of several tabs, one is told.
   */
  onFailedChange(listener: (failed: FailedChange<S>, tx: X) => unknown): () => void
  /**
   * The sync actors this device has something for that they may not have: a change they
   * have not answered, or a file not known to be stored. Empty, nothing is lost by signing out.
   */
  pending: Live<{ kind: string; id: string }[]>
}
