// The proposed shape of a sync definition, as types: what a sync actor and
// every device of an app must agree on, as data. It is the one thing all
// of an app's platforms share. It is written once, in TypeScript, beside
// the server's tables; `mofu generate` writes it out as a manifest and as
// a file of code for each platform, and those are committed.
//
// The shape is to be a protobuf message, like the protocol's own. The
// manifest is that message as JSON, so that a change to it reads as one
// in review.

/** One column of a synced table, and how changes to it meet. */
export type ColumnDefinition = {
  name: string
  /** What SQLite stores in it. */
  type: 'integer' | 'real' | 'text' | 'blob'
  nullable: boolean
  /**
   * `last`: the value that arrives last stands. `reject`: a value made on
   * an older one is refused. `server`: a function on the server decides.
   * `counter`: what is sent is how much was added. `merge`: what is sent
   * is a part of a document.
   */
  rule: 'last' | 'reject' | 'server' | 'counter' | 'merge'
  /** For `merge`: the name of the document's format, which each side has a library for. */
  format?: string
}

/** One synced table. */
export type TableDefinition = {
  /** The table's name in SQLite, on the actor and on every device. */
  name: string
  /** The key's columns, in the key's order. */
  key: string[]
  columns: ColumnDefinition[]
  /** The column that says which partition a row is in. It never changes. */
  partitionBy?: string
  /** Held by the page: the newest rows, and older ones as a device asks. */
  paged: boolean
  /**
   * The row each row of this table follows, and the columns that hold its
   * key. A row is held where its parent is held, by partition and by page;
   * it is kept from whoever its parent is kept from; and it is deleted
   * with its parent.
   */
  follows?: { table: string; by: string[] }
}

/** A sync definition as data: what can be written to a file and read in any language. */
export type Manifest = {
  /** The name of this kind of sync actor: `workspace`, `person`. */
  actor: string
  tables: TableDefinition[]
}

/**
 * A definition as a client is given it: what `mofu generate` writes for
 * each platform. It is data only, and depends on no library for tables.
 */
export type Definition = {
  /** The form of this value. A client refuses one it was not built for. */
  format: 1
  /** What a device says in hello, and an actor compares. Worked out once, when the file is generated. */
  digest: string
  manifest: Manifest
}

/** The digest of a manifest. Only the generator and the server work it out. */
export declare function digest(manifest: Manifest): string

/** What is wrong with going from one manifest to the next, for a device still on the first. Empty where nothing is. */
export declare function breaks(from: Manifest, to: Manifest): string[]
