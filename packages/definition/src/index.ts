// A sync contract as data: what a sync actor and every device of an app
// must agree on. A sync definition is written once, in TypeScript, beside
// the server's tables (`@mofu-sync/orm/schema`); the part of it a device
// needs is the contract, and `mofu generate` writes that out as a manifest
// and as a file of code for each platform, and those are committed.
//
// The contract says how a change to each column is represented: that is
// what a device needs to record a write, to send it, and to show it over
// what is confirmed. It includes declared scalar rules. The actor runs
// conflict resolution. Worker functions and authorization stay private.
//
// The manifest is the protobuf message of proto/mofu/v1/manifest.proto. Its digest is
// taken of that message's bytes, written here by hand: the message is
// small, and the bytes must be the same wherever they are written. Nothing
// here is the runtime's: a Worker and Node work out the same digest.

const types = ['integer', 'real', 'text', 'blob'] as const
const representations = ['value', 'counter', 'set', 'map', 'payload'] as const

/** One column of a synced table, and how a change to it is represented. */
/**
 * The largest row that is synced, in bytes: the values of its synced columns together. A text is counted as its UTF-8, bytes as
 * themselves, a number as 8 and a null as nothing. So D1 holds any of them.
 */
export const rowMax = 2_000_000
/**
 * The most that may follow one row, in bytes: the rows that have it as their parent, and those that have them, as the JSON they
 * are sent in. The row itself is not counted, so it is written as freely with many following it as with none. A page carries a row
 * with all that follow it, and so is no more than a row and this.
 */
export const followingMax = 2_000_000
/** The most one connection may have relayed at once: an event, or what it says of itself, all its speakers together. */
export const relayMax = 4_000
/**
 * What a value relayed counts against `relayMax`: the bytes of its UTF-8 as JSON, written as RFC 8785 writes it. That is how
 * `JSON.stringify` writes a value read from JSON, but for the order of the keys, which leaves the length as it is.
 */
export const relayed = (value: unknown): number => utf8.encode(JSON.stringify(value) ?? '').length

export type ColumnDefinition = {
  name: string
  /** What SQLite stores in it. */
  type: (typeof types)[number]
  nullable: boolean
  /**
   * What a device sends of a write. `value`: the value written, with the
   * version it was written on; every write is sent, and the actor resolves
   * them. `counter`: how much was added. `set`: the elements added and
   * removed. `map`: the keys set and removed. `payload`: a merge payload
   * of the column's format.
   */
  representation: (typeof representations)[number]
  /** The payload codec name, scalar domain and policy, or versioned extension contract. */
  format?: string
  /** The column holds a reference to an attachment: bytes kept outside the row. It is text, and a `value` column. */
  attachment?: boolean
}

/**
 * What an attachment column holds: bytes kept outside the row, named. A
 * client makes one from a file, and the app writes it like any value.
 * `meta` is the app's own: a width, a duration, a placeholder.
 */
export type Reference<A = undefined> = {
  /** The attachment id: 32 hex digits, made on the device. */
  id: string
  /** The number of bytes. */
  size: number
  /** The media type, as the device said it. */
  type: string
  name?: string
  meta?: A
}

/** A write refused, with the reason the person is told. */
export class Rejected {
  readonly reason: string
  constructor(reason: string) {
    this.reason = reason
  }
}

/** One synced table. */
export type TableDefinition = {
  /** The table's name in SQLite, on the actor and on every device. */
  name: string
  /** The key's columns, in the key's order. */
  key: readonly string[]
  columns: readonly ColumnDefinition[]
  /** The column that says which partition a row is in. It never changes. */
  partitionBy?: string
  /** Held by the page: the newest rows, and older ones as a device asks. */
  paged: boolean
  /**
   * The row each row of this table follows, and the columns that hold its
   * key. A row is held where its parent is held, by partition and by page;
   * it excludes whoever its parent excludes; and it is deleted
   * with its parent.
   */
  parent?: { table: string; by: readonly string[] }
}

/** A sync contract as data: what can be written to a file and read in any language. */
export type Manifest = {
  /** The name of this kind of sync actor: `workspace`, `person`. */
  actor: string
  tables: readonly TableDefinition[]
}

/**
 * A contract as a client is given it: what `mofu generate` writes for
 * each platform. It is data only, and depends on no library for tables.
 */
export type Definition = {
  /** The form of this value. A client refuses one it was not built for. */
  format: 1
  /** What a device says in hello, and an actor compares. Worked out once, when the file is generated. */
  digest: string
  manifest: Manifest
}

/**
 * A manifest read from somewhere it may not be one, such as a file of another commit: the value as a manifest, or an error
 * that says the first thing wrong with it. Every member is to be there and of its type, and none besides: one written by a
 * later Mofu, with something this one does not know, is not read as if it lacked it.
 */
export function manifestOf(value: unknown): Manifest {
  const fail = (what: string): never => {
    throw new Error(`not a manifest: ${what}`)
  }
  const text = (v: unknown) => typeof v === 'string' && v !== ''
  const texts = (v: unknown) => Array.isArray(v) && v.every(text)
  const members = (
    v: unknown,
    at: string,
    needed: Record<string, (v: unknown) => boolean>,
    optional: Record<string, (v: unknown) => boolean> = {},
  ) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return fail(`${at} is not an object`)
    for (const [name, is] of Object.entries(needed))
      if (!is((v as Record<string, unknown>)[name])) fail(`${at} has no "${name}", or not one of its type`)
    for (const [name, held] of Object.entries(v)) {
      if (name in needed) continue
      if (!(name in optional)) fail(`${at} has "${name}", which is no part of a manifest`)
      if (!optional[name]!(held)) fail(`"${name}" of ${at} is not of its type`)
    }
  }
  const among = (all: readonly string[]) => (v: unknown) => all.includes(v as string)
  const bool = (v: unknown) => typeof v === 'boolean'
  members(value, 'it', { actor: text, tables: Array.isArray })
  const manifest = value as Manifest
  manifest.tables.forEach((t: unknown, i) => {
    members(
      t,
      `table ${i}`,
      { name: text, key: (v) => texts(v) && (v as unknown[]).length > 0, columns: Array.isArray, paged: bool },
      { partitionBy: text, parent: (v) => typeof v === 'object' && v !== null },
    )
    const table = t as TableDefinition
    table.columns.forEach((c: unknown, j) =>
      members(
        c,
        `column ${j} of "${table.name}"`,
        { name: text, type: among(types), nullable: bool, representation: among(representations) },
        { format: text, attachment: bool },
      ),
    )
    if (table.parent) members(table.parent, `the parent of "${table.name}"`, { table: text, by: texts })
    for (const name of [...table.key, ...(table.partitionBy ? [table.partitionBy] : []), ...(table.parent?.by ?? [])])
      if (!table.columns.some((c) => c.name === name)) fail(`"${table.name}" has no column "${name}"`)
  })
  return manifest
}

/**
 * What an app built with an older manifest could not live with under a newer one, each said in a line: none where the newer
 * only adds tables, and columns that may be null. Then what a device wrote under the older means the same under it. A manifest
 * does not say which columns have a default, so a new one that may not be null is among them.
 */
export function breaks(older: Manifest, newer: Manifest): string[] {
  if (older.actor !== newer.actor) return [`the sync actor was "${older.actor}", and is "${newer.actor}"`]
  const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y)
  const said = (c: ColumnDefinition) =>
    `${c.type}${c.nullable ? '' : ' not null'}${c.representation === 'value' ? '' : `, a ${c.representation}`}${c.format ? ` of ${c.format}` : ''}${c.attachment ? ', an attachment' : ''}`
  const parent = (t: TableDefinition) => (t.parent ? `"${t.parent.table}" by (${t.parent.by.join(', ')})` : 'no row')
  return older.tables.flatMap((was) => {
    const now = newer.tables.find((t) => t.name === was.name)
    if (!now) return [`"${was.name}" is synced no more`]
    const had = new Set(was.columns.map((c) => c.name))
    return [
      ...(same(was.key, now.key) ? [] : [`"${was.name}" had the key (${was.key.join(', ')}), and has (${now.key.join(', ')})`]),
      ...(was.partitionBy === now.partitionBy
        ? []
        : [
            `"${was.name}" was ${was.partitionBy ? `partitioned by "${was.partitionBy}"` : 'not partitioned'}, and is ${now.partitionBy ? `partitioned by "${now.partitionBy}"` : 'not partitioned'}`,
          ]),
      ...(was.paged === now.paged
        ? []
        : [
            `"${was.name}" was ${was.paged ? 'held by the page' : 'held whole'}, and is ${now.paged ? 'held by the page' : 'held whole'}`,
          ]),
      ...(same(was.parent, now.parent) ? [] : [`a row of "${was.name}" followed ${parent(was)}, and follows ${parent(now)}`]),
      ...was.columns.flatMap((c) => {
        const d = now.columns.find((d) => d.name === c.name)
        if (!d) return [`"${was.name}"."${c.name}" is synced no more`]
        return said(c) === said(d) ? [] : [`"${was.name}"."${c.name}" was ${said(c)}, and is ${said(d)}`]
      }),
      ...now.columns
        .filter((c) => !had.has(c.name) && !c.nullable)
        .map((c) => `"${was.name}"."${c.name}" is new and may not be null: an older app makes rows without it`),
    ]
  })
}

/** Whether a manifest only adds to an older one: tables, and columns that may be null. */
export const adds = (older: Manifest, newer: Manifest): boolean => breaks(older, newer).length === 0

// The protobuf wire format, as far as a manifest needs it: fields in the
// order of their numbers, and a field left out where it holds its default.

const utf8 = new TextEncoder()

function varint(n: number): number[] {
  const out: number[] = []
  while (n > 0x7f) {
    out.push((n & 0x7f) | 0x80)
    n = Math.floor(n / 128)
  }
  out.push(n)
  return out
}

const bytes = (field: number, value: number[]) => [...varint((field << 3) | 2), ...varint(value.length), ...value]
const string = (field: number, value: string) => bytes(field, [...utf8.encode(value)])
/** A bool or an enum. Zero, the default, is left out. */
const number = (field: number, value: number) => (value === 0 ? [] : [...varint(field << 3), ...varint(value)])

const byName = <T extends { name: string }>(a: T, b: T) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)

const column = (c: ColumnDefinition) => [
  ...string(1, c.name),
  ...number(2, types.indexOf(c.type) + 1),
  ...number(3, c.nullable ? 1 : 0),
  ...number(4, representations.indexOf(c.representation) + 1),
  ...(c.format === undefined ? [] : string(5, c.format)),
  ...number(6, c.attachment ? 1 : 0),
]

const table = (t: TableDefinition) => [
  ...string(1, t.name),
  ...t.key.flatMap((k) => string(2, k)),
  ...t.columns.toSorted(byName).flatMap((c) => bytes(3, column(c))),
  ...(t.partitionBy === undefined ? [] : string(4, t.partitionBy)),
  ...number(5, t.paged ? 1 : 0),
  ...(t.parent === undefined ? [] : bytes(6, [...string(1, t.parent.table), ...t.parent.by.flatMap((b) => string(2, b))])),
]

/**
 * A manifest as its protobuf message, with its tables in the order of
 * their names and each table's columns in the order of theirs, so that
 * the order they were declared in changes nothing.
 */
export function encode(manifest: Manifest): Uint8Array {
  return Uint8Array.from([...string(1, manifest.actor), ...manifest.tables.toSorted(byName).flatMap((t) => bytes(2, table(t)))])
}

/** The digest of a manifest: the first 8 bytes of the SHA-256 of its message, in hex. */
export function digest(manifest: Manifest): string {
  return sha256(encode(manifest))
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

// SHA-256 (FIPS 180-4), written out because a digest is worked out where a
// definition is made, at once, and the runtimes' own are not all at once.
const K = Uint32Array.from([...primes(64)].map((p) => Math.floor((Math.cbrt(p) % 1) * 2 ** 32)))

function* primes(count: number) {
  for (let n = 2, found = 0; found < count; n++) {
    let prime = true
    for (let d = 2; d * d <= n; d++) if (n % d === 0) prime = false
    if (prime) {
      found++
      yield n
    }
  }
}

/** The SHA-256 of some bytes, as 32 numbers. */
export function sha256(message: Uint8Array): number[] {
  const h = Uint32Array.from([...primes(8)].map((p) => Math.floor((Math.sqrt(p) % 1) * 2 ** 32)))
  // The message, a 1 bit, zeros, and its length in bits, to a multiple of 64 bytes.
  const padded = new Uint8Array(Math.ceil((message.length + 9) / 64) * 64)
  padded.set(message)
  padded[message.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(padded.length - 8, Math.floor(message.length / 2 ** 29))
  view.setUint32(padded.length - 4, (message.length * 8) >>> 0)

  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n))
  const w = new Uint32Array(64)
  for (let block = 0; block < padded.length; block += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(block + i * 4)
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15]!
      const b = w[i - 2]!
      w[i] = w[i - 16]! + (rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3)) + w[i - 7]! + (rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10))
    }
    let [a, b, c, d, e, f, g, hh] = h as unknown as number[]
    for (let i = 0; i < 64; i++) {
      const t1 = (hh! + (rotr(e!, 6) ^ rotr(e!, 11) ^ rotr(e!, 25)) + ((e! & f!) ^ (~e! & g!)) + K[i]! + w[i]!) >>> 0
      const t2 = ((rotr(a!, 2) ^ rotr(a!, 13) ^ rotr(a!, 22)) + ((a! & b!) ^ (a! & c!) ^ (b! & c!))) >>> 0
      ;[hh, g, f, e, d, c, b, a] = [g, f, e, (d! + t1) >>> 0, c, b, a, (t1 + t2) >>> 0]
    }
    ;[a, b, c, d, e, f, g, hh].forEach((v, i) => (h[i] = h[i]! + v!))
  }
  return [...h].flatMap((v) => [v >>> 24, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff])
}
