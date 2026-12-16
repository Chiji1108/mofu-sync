// The messages between a device and an actor, as this first runtime sends them: JSON. The wire format is not
// settled (website/content/docs/spec), and nothing outside this file and the host's binding depends on it.

/** What a column holds, as SQLite gives it. No bytes yet: they need the wire format. */
export type Value = string | number | null
export type Values = Record<string, Value>
/** The key's columns, in the key's order. */
export type Key = Value[]

/** One operation of a device's. `on` names the generation of the column it was made on: none, where the device knew of none. */
export type Operation = { seq: number; table: string; key: Key; gen: string } & (
  /** `after`: the generation the device itself had deleted under this key. `seen`: its seen-through version. */
  | { kind: 'insert'; values: Values; after?: string; seen: number }
  | { kind: 'update'; values?: Record<string, { value: Value; base: number; on?: number }>; amounts?: Record<string, { amount: number; on?: number }> }
  | { kind: 'delete' }
)

export type Hello = {
  type: 'hello'
  contract: string
  client: string
  actor: string | null
  cursor: number | null
  /** The identity the device took its rows under. */
  syncedIdentity: string | null
}
export type Push = { type: 'push'; batch: number; ops: Operation[] }
/** The device has the part it was sent, and takes the next. */
export type Next = { type: 'next' }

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
export type Welcome = { type: 'welcome'; actor: string; identity: string; version: number; lastBatch: number; fullResync: boolean }
export type Incompatible = { type: 'incompatible' }
export type Changes = {
  type: 'changes'
  changes: Change[]
  /** The version these follow on from: the same in every part. Absent in a full resync. */
  after?: number
  version: number
  caughtUp?: boolean
  /**
   * There are more, which the actor reads when the device says `next`. The device keeps the parts aside and takes them in
   * as one with the last. A later part may say a row of an earlier one again, as it has become since, or that a row is
   * gone that no part had.
   */
  more?: boolean
  batch?: Batch
  results?: Result[]
}
