// The messages between a device and an actor, as the code holds them. On a socket they are protobuf (wire.ts), and nothing
// but that file and what holds a socket knows it.

import type { Element, Scalar } from './merge.ts'

/** What a column holds, as SQLite gives it. Bytes are base64 here, and wherever the core holds them. */
export type Value = string | number | null
export type Values = Record<string, Value>
/** The key's columns, in the key's order. */
export type Key = Value[]

/**
 * One operation of a device's. `on` names the generation of the column it was made on: none, where the device knew of none.
 * `atomic` names the transaction of the app's it was made in, where the app asked that all of it be applied or none: those that
 * name one follow each other in a batch, and the actor applies them all, or none of them.
 */
export type Operation = { seq: number; table: string; key: Key; gen: string; atomic?: number } & (
  /**
   * `after`: the generation the device itself had deleted under this key. `seen`: its seen-through version. `parent`: the
   * generation of the row it follows, in a table whose rows follow others. `at`, here and of an update's values: when the write was
   * made, by the device's clock.
   */
  | { kind: 'insert'; values: Values; after?: string; seen: number; parent?: string; at?: number }
  | { kind: 'update'; at?: number; values?: Record<string, { value: Value; base: number; on?: number }>; amounts?: Record<string, { amount: number; on?: number }>; payloads?: Record<string, { payload: string; on?: number }>; elements?: Record<string, { added: Element[]; removed: Element[]; on?: number }>; entries?: Record<string, { set: Record<string, Scalar>; removed: string[]; on?: number }> }
  | { kind: 'delete' }
)

/** An operation that could not be read, and why: the actor rejects it, and applies the others of its batch. */
export type Unread = { seq: number; unread: string; atomic?: number }

export type Hello = {
  type: 'hello'
  contract: string
  client: string
  /** Whose the device's database is. */
  account: string
  actor: string | null
  cursor: number | null
  /** The `identity` of the welcome the device took its rows under. */
  syncedIdentity: string | null
}
/**
 * `own`: the versions earlier batches of this client's took, each after one and through another, of those confirmed while operations
 * waited behind them. What such a batch wrote is known to what comes after it, so it is in conflict with none of it.
 */
/** `unread`: those of its operations that could not be read. What reads a push says them, and no device does. */
export type Push = { type: 'push'; batch: number; ops: Operation[]; own?: Own; unread?: Unread[] }
export type Own = [after: number, through: number][]
/** The device has the part it was sent, and takes the next. */
export type Next = { type: 'next' }
/** An attachment the device made, and has not been told is stored. `mediaType` is the reference's `type`. */
export type Attach = { type: 'attach'; id: string; size: number; mediaType: string }
/** The answer to an `attach`: the bytes are stored, or the upload to send the parts to, or why nothing is taken. */
export type Attached = { type: 'attached'; id: string } & ({ stored: true } | { upload: string } | { refused: 'too large' | 'taken' })
/** An attachment has been kept as stored. Said once, to whoever is connected and may read it. */
export type Stored = { type: 'stored'; id: string }
/**
 * Rows of a paged or partitioned table that the device does not hold: of one partition the newest, those that arrived at
 * a version or before it, or those that arrived after one; or rows by their keys. `partition` is null in a table that is
 * not partitioned. How many rows come is the actor's to say.
 */
export type Ask = { type: 'ask'; request: number; table: string } & ({ partition: Value; before?: number; after?: never } | { partition: Value; after: number; before?: never } | { keys: Key[] })

/**
 * What is relayed and not stored: a presence, which takes the place of what this speaker said last, and is gone where it is null; or an
 * event, said once. `speaker` is who on the device speaks, for tabs that share a socket.
 */
export type Say = { type: 'say'; speaker: number; presence: unknown } | { type: 'say'; event: unknown }
/** `connection` names the socket it was said on, among those open. `identity` is the actor's word, and null for the app's server. */
export type Said = { type: 'said'; connection: number; identity: string; speaker: number; presence: unknown } | { type: 'said'; identity: string | null; event: unknown }

/** `reset`: the write was made on a generation of its column that the server has since ended. */
export type ChangeResult = 'applied' | 'rejected' | 'gone' | 'reset'
/** By the operation's seq, with the reason where the app gave one. */
export type Result = [seq: number, result: ChangeResult, reason?: string]

/** What a device is told of one row. Versions are said of the value columns alone: nothing is in conflict with an amount. */
export type Change = { table: string; key: Key; gen: string } & (
  /** `versions` has the columns written since the row arrived. `gens` are those of inserts coalesced into the row. */
  | { kind: 'insert'; arrival: number; gens?: string[]; values: Values; versions?: Record<string, number>; restarted?: Record<string, number> }
  /** `restarted` names the columns that began a generation since. */
  | { kind: 'update'; gens?: string[]; values: Values; versions?: Record<string, number>; restarted?: Record<string, number> }
  | { kind: 'delete' }
)

export type Batch = { number: number; after: number; version: number }
/** `identity` names who the device was let in as: the identity, and the membership where the app says one. */
export type Welcome = { type: 'welcome'; actor: string; identity: string; version: number; lastBatch: number; fullResync: boolean }
export type Incompatible = { type: 'incompatible' }
/**
 * The device may not connect, and is told why before its socket is closed. `unauthenticated`: nobody is signed in, or another than
 * the database's. `refused`: they may not connect to this actor. `ended`: the actor is no more.
 */
export type Refused = { type: 'refused'; reason: 'unauthenticated' | 'refused' | 'ended' }
export type Changes = {
  type: 'changes'
  changes: Change[]
  /** The version these follow on from: the same in every part. Absent in a full resync. */
  after?: number
  version: number
  caughtUp?: boolean
  /** There are more, which the actor reads when the device says `next`. The device keeps the parts aside and takes them in as one with the last. */
  more?: boolean
  batch?: Batch
  results?: Result[]
}
/** Arrivals after one version and through another, in one partition. With no `through` it is the partition's head: it reaches `version` and grows. */
export type Range = { partition: Value; after: number; through?: number }
/**
 * What was asked for, as it is at `version`. That is the device's cursor, but where the actor is sending it parts: then it is
 * later, and the device takes the page in with the changes that bring it there.
 */
export type Page = {
  type: 'page'
  request: number
  rows: Extract<Change, { kind: 'insert' }>[]
  /** What these rows are all of, for whoever is asking: one range, or for rows asked for by key one for each. */
  ranges: Range[]
  version: number
  /** The keys asked for of which there is no row. One that is neither here nor among the rows is to be asked for again. */
  gone?: Key[]
}

/** Every message a device sends, and every one an actor sends. */
export type FromDevice = Hello | Push | Next | Ask | Say | Attach
export type FromActor = Welcome | Incompatible | Refused | Changes | Page | Said | Attached | Stored
