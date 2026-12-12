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
  /** Kept outside the actor, and raised each time it is put back from a copy. */
  epoch: number
  /** The version at which a copy was last taken, if one was. */
  copy: number | null
  tables: Table[]
  /** What it has handed on downstream that no one has read. */
  handedOn: Seen<string[]>
}

/**
 * Why a change did not hold, in the protocol's words. `rejected`: a rule
 * refused it. `gone`: the row it was for had been deleted. `removed`: the
 * actor was put back, and the change may not have been saved.
 */
export type Outcome = 'rejected' | 'gone' | 'removed'
/** What an app was told of a change that did not hold: why, and in what words. */
export type Notice = { outcome: Outcome; text: string }

/** A change written on a device that the server has not answered. */
export type Pending = { table: string; key: string; text: string }

/** What only the device itself can say. */
export type Local = {
  /** The version up to which it has everything, if it has anything. */
  cursor: number | null
  /** What the app's tables hold: the confirmed rows with the pending changes applied. */
  tables: Table[]
  /** The rows as the server last confirmed them. */
  confirmed: Table[]
  pending: Pending[]
  /** The partitions it holds, and whether from their first row. */
  holding: { table: string; partition: string; fromTheFirst: boolean }[]
  /** What the app has been told of changes that did not hold. */
  notices: Notice[]
}

export type DeviceSnapshot = {
  id: string
  connection: 'open' | 'closed'
  local: Seen<Local>
}

/** One that reads what an actor hands on. */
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
 * and `refused` where one of them did not hold. `ask` asks for rows and
 * `rows` answers. `said` is passed on and not stored.
 */
export type Message = 'hello' | 'welcome' | 'push' | 'changes' | 'confirmed' | 'refused' | 'ask' | 'rows' | 'said'

export type Event =
  /** A message, when it is read at the other end. */
  | { kind: 'message'; from: string; to: string; what: Message; text: string }
  /** The app wrote to its table, and the change is pending. */
  | { kind: 'wrote'; device: string; text: string }
  /** The actor applied changes and gave them a version. */
  | { kind: 'applied'; actor: string; version: number }
  | { kind: 'connected'; device: string }
  | { kind: 'disconnected'; device: string }
  /** The app was told that a change of its own did not hold. */
  | { kind: 'told'; device: string; outcome: Outcome; text: string }
