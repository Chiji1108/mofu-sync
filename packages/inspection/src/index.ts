// What can be observed of a sync actor and its devices: what each holds
// now (a snapshot) and what happened (events), in one shape whatever is
// being observed. Today the only thing observed is the model
// (packages/model), for the figures on the site. The shape is a proposal:
// it was drawn from that one source, and is expected to change when there
// is a server and a client to observe.
//
// Nothing here is the protocol. An event is what an observer saw happen,
// and many of them never cross a socket.

/**
 * Not observed. A device that is not connected cannot be asked what it
 * holds, and that is not the same as its holding nothing.
 */
export const unknown = { unknown: true } as const
export type Unknown = typeof unknown
export type Seen<T> = T | Unknown
export const seen = <T>(x: Seen<T>): x is T => !(typeof x === 'object' && x !== null && 'unknown' in x)

export type Value = string | number | boolean | null | string[]
export type Row = { key: string; values: Record<string, Value> }
export type Table = { name: string; rows: Row[] }

export type ActorSnapshot = {
  id: string
  version: number
  /** Kept outside the actor, and raised each time it is restored. */
  epoch: number
  /** The version at which a copy was last taken, if one was. */
  copy: number | null
  tables: Table[]
  /** What it has delivered downstream that no one has read. */
  delivered: Seen<string[]>
}

/**
 * What an actor did with one row change: it made it, a rule or a check
 * refused it, or the row was not there for the sender.
 */
export type ChangeResult = 'applied' | 'rejected' | 'gone'
/**
 * What an app is told of an operation that has left the outbox: the
 * actor's result, or `removed` where the actor no longer holds one. A
 * removed operation may have been applied.
 */
export type OperationOutcome = ChangeResult | 'removed' | 'reset'
/** What an app was told of an operation whose outcome is not `applied`: which, and in what words. */
export type Notice = { outcome: Exclude<OperationOutcome, 'applied'>; text: string }

/** A change written on a device that the server has not answered. */
export type Operation = { table: string; key: string; text: string }

/** What only the device itself can say. */
export type Local = {
  /** The version up to which it has everything, if it has anything. */
  cursor: number | null
  /** What the app's tables hold: the confirmed rows with the outbox applied. */
  tables: Table[]
  /** The rows as the server last confirmed them. */
  confirmed: Table[]
  outbox: Operation[]
  /** The partitions it holds, and whether from their first row. */
  holding: { table: string; partition: string; fromTheFirst: boolean }[]
  /** What the app has been told of operations whose outcome is not `applied`. */
  notices: Notice[]
}

export type DeviceSnapshot = {
  id: string
  connection: 'open' | 'closed'
  local: Seen<Local>
}

/** One that reads what an actor delivers downstream. */
export type ReaderSnapshot = { id: string; reached: number; tables: Table[] }

export type Snapshot = {
  actors: ActorSnapshot[]
  devices: DeviceSnapshot[]
  readers: ReaderSnapshot[]
  /** What a check of the whole found wrong. Empty, unless a rule is broken. */
  diagnostics: string[]
}

/**
 * What a message was to the one who read it. `changes` is what the server
 * sends down; `confirmed` is that with word of the reader's own changes,
 * and `refused` where one of them was not applied. `ask` asks for rows and
 * `rows` answers. `said` is relayed and not stored.
 */
export type Message = 'hello' | 'welcome' | 'push' | 'changes' | 'confirmed' | 'refused' | 'ask' | 'rows' | 'said'

export type Event =
  /** A message, when it is read at the other end. */
  | { kind: 'message'; from: string; to: string; what: Message; text: string }
  /** The app wrote to its table, and the operation is in the outbox. */
  | { kind: 'wrote'; device: string; text: string }
  /** The actor applied changes and gave them a version. */
  | { kind: 'applied'; actor: string; version: number }
  | { kind: 'connected'; device: string }
  | { kind: 'disconnected'; device: string }
  /** The app was told the outcome of an operation of its own, where it is not `applied`. */
  | { kind: 'told'; device: string; outcome: Exclude<OperationOutcome, 'applied'>; text: string }
