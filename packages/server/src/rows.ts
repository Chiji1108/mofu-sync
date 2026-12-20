import { rowMax, type ColumnDefinition, type TableDefinition } from '@mofu-sync/definition'
import { elementsOf, entriesOf, fromBase64, toBase64 } from '@mofu-sync/definition/merge'
import type { Key, Value, Values } from '@mofu-sync/definition/messages'
import { first, quote, type Sql } from './sql.ts'

// Mofu's record of a row is in the row, in four columns of its own on the app's table
// (website/content/docs/architecture/(synchronization)/server.mdx, "What Mofu does there").

/** Who is sent a row: everyone, everyone but some identities, or some identities only. It never changes for a row. */
export type Visibility = null | { exclude: string[] } | { include: string[] }
export const sees = (v: Visibility, identity: string) => v === null || ('include' in v ? v.include.includes(identity) : !v.exclude.includes(identity))
export const visibilityOf = (said: { exclude?: string[]; include?: string[] }): Visibility => {
  const tidy = (xs: string[]) => [...new Set(xs)].sort()
  return said.include ? { include: tidy(said.include) } : said.exclude?.length ? { exclude: tidy(said.exclude) } : null
}

export type Row = {
  key: Key
  values: Values
  arrival: number
  version: number
  visibility: Visibility
  /** The row's generation, then those of inserts coalesced into it. */
  gens: string[]
  /** The version at which each of those was coalesced. */
  joined: number[]
  /** The version that last wrote each column written since the row arrived. */
  wrote: Record<string, number>
  /** The generation of each column restarted: the version at which it last was. */
  restarted: Record<string, number>
  /** When the value of each column resolved by the latest edit was written, as the actor judged it. No device is sent it. */
  edited: Record<string, number>
  /** Of a row that has a parent: the bytes it was counted as among what follows those above it, when it was last written. None, of a row written before its table had one: it is counted when it is next written. */
  bytes?: number
  /** The bytes of all that follows the row, each as it was counted. Mofu's alone: writing it is no write of the row. */
  following: number
}

type Metadata = { g: string[]; j?: number[]; v?: Record<string, number>; r?: Record<string, number>; e?: Record<string, number> }
const some = <T extends object>(x: T) => (Object.keys(x).length > 0 ? x : undefined)

/** Who is sent a row that follows another: those who are sent both. */
export function both(x: Visibility, y: Visibility): Visibility {
  if (x === null || y === null) return x ?? y
  if ('include' in x) return { include: x.include.filter((i) => sees(y, i)) }
  if ('include' in y) return { include: y.include.filter((i) => sees(x, i)) }
  return visibilityOf({ exclude: [...x.exclude, ...y.exclude] })
}

const utf8 = new TextEncoder()

/** A row would be over `rowMax`. Nothing of it was kept. */
export class TooLarge extends Error {}
/** More would follow a row than `followingMax`. */
export class TooMuch extends Error {}

const base64 = /^[A-Za-z0-9+/]*={0,2}$/
/** Whether a value may be in a column, as the definition says it: an integer is one a JavaScript number holds exactly. */
export function fits(column: ColumnDefinition, value: Value): boolean {
  if (value === null) return column.nullable
  if (column.representation === 'set') return elementsOf(value) !== undefined
  if (column.representation === 'map') return entriesOf(value) !== undefined
  // Whether its bytes are of the column's format is for the format to say.
  // Bytes are base64 here, as they are read from a socket: a text in their place is no value of the column.
  if (column.type === 'blob') return typeof value === 'string' && value.length % 4 === 0 && base64.test(value)
  if (column.type === 'text') return typeof value === 'string'
  return column.type === 'integer' ? Number.isSafeInteger(value) : typeof value === 'number' && Number.isFinite(value)
}

/** One synced table: the statements Mofu runs on it, and the reading of a row. */
export class Table {
  readonly name: string
  readonly columns: Map<string, ColumnDefinition>
  readonly key: readonly string[]
  readonly paged: boolean
  readonly partitionBy: string | undefined
  /** The columns that name the row each row of this follows, the table that one is in, and the tables whose rows follow this one's. */
  readonly by: readonly string[]
  parent: Table | undefined
  readonly followed: Table[] = []
  private sql: Sql
  private statements: { one: string; delete: string; following: string; deleteFollowing: string; since: string; where: string; arrived: string; after: string }

  constructor(sql: Sql, definition: TableDefinition) {
    this.sql = sql
    this.name = definition.name
    this.key = definition.key
    this.paged = definition.paged
    this.partitionBy = definition.partitionBy
    this.by = definition.parent?.by ?? []
    this.columns = new Map(definition.columns.map((c) => [c.name, c]))
    const t = quote(this.name)
    const is = (columns: readonly string[]) => columns.map((c) => `${quote(c)} = ?`).join(' and ')
    const where = is(this.key)
    this.statements = {
      where,
      one: `select * from ${t} where ${where}`,
      delete: `delete from ${t} where ${where}`,
      following: `select * from ${t} where ${is(this.by)}`,
      deleteFollowing: `delete from ${t} where ${is(this.by)}`,
      since: `select * from ${t} where _mofu_version > ? order by _mofu_version`,
      arrived: `select * from ${t} where ${this.partitionBy ? `${quote(this.partitionBy)} = ? and ` : ''}_mofu_arrival <= ? order by _mofu_arrival desc`,
      after: `select * from ${t} where ${this.partitionBy ? `${quote(this.partitionBy)} = ? and ` : ''}_mofu_arrival > ? order by _mofu_arrival`,
    }
  }

  /** Every device has all of it. Otherwise each has the partitions and the pages it asks for, and what follows their rows. */
  get whole(): boolean {
    return this.parent ? this.parent.whole : !this.partitionBy && !this.paged
  }

  /** Mofu's columns and index, made where the app's table has none. A table with rows of its own is not taken as it is. */
  setUp() {
    const t = quote(this.name)
    const has = new Set([...this.sql.run(`select name from pragma_table_info(?)`, this.name)].map((c) => c.name))
    if (has.size === 0) throw new Error(`there is no table "${this.name}"`)
    if (!has.has('_mofu_version')) {
      if (first(this.sql.run(`select 1 as x from ${t} limit 1`))) throw new Error(`"${this.name}" has rows from before it was synced`)
      this.sql.run(`alter table ${t} add column _mofu_arrival integer`)
      this.sql.run(`alter table ${t} add column _mofu_version integer`)
      this.sql.run(`alter table ${t} add column _mofu_visibility text`)
      this.sql.run(`alter table ${t} add column _mofu_metadata text`)
    }
    // Where a table is given a parent, or rows to follow its own, after it was synced, there is nothing yet to count.
    if (this.followed.length > 0 && !has.has('_mofu_following')) this.sql.run(`alter table ${t} add column _mofu_following integer`)
    if (this.parent && !has.has('_mofu_bytes')) this.sql.run(`alter table ${t} add column _mofu_bytes integer`)
    this.sql.run(`create index if not exists ${quote(`_mofu_${this.name}_version`)} on ${t} (_mofu_version)`)
    // A key that begins with the row followed finds those that follow it already.
    if (this.parent && this.by.some((c, i) => c !== this.key[i])) this.sql.run(`create index if not exists ${quote(`_mofu_${this.name}_follows`)} on ${t} (${this.by.map(quote).join(', ')})`)
    if (this.paged || this.partitionBy) this.sql.run(`create index if not exists ${quote(`_mofu_${this.name}_arrival`)} on ${t} (${this.partitionBy ? `${quote(this.partitionBy)}, ` : ''}_mofu_arrival)`)
  }

  /** The bytes of a row's values, as `rowMax` counts them. */
  size(values: Values): number {
    let bytes = 0
    for (const [c, column] of this.columns) {
      const v = values[c]
      if (typeof v === 'number') bytes += 8
      else if (typeof v === 'string') bytes += column.type === 'blob' ? Math.floor((v.length * 3) / 4) - (v.endsWith('==') ? 2 : v.endsWith('=') ? 1 : 0) : utf8.encode(v).length
    }
    return bytes
  }
  get(key: Key): Row | undefined {
    const row = first(this.sql.run(this.statements.one, ...key))
    return row && this.read(row)
  }
  /** Columns with no value take the table's defaults, and the row is given what they are. */
  insert(row: Row) {
    const given = Object.keys(row.values)
    const all = [...given, '_mofu_arrival', '_mofu_version', '_mofu_visibility', '_mofu_metadata', ...(this.parent ? ['_mofu_bytes'] : [])]
    this.sql.run(`insert into ${quote(this.name)} (${all.map(quote).join(', ')}) values (${all.map(() => '?').join(', ')})`, ...given.map((c) => this.stored(c, row.values[c]!)), row.arrival, row.version, row.visibility && JSON.stringify(row.visibility), metadata(row), ...(this.parent ? [row.bytes ?? null] : []))
    if (given.length < this.columns.size) Object.assign(row.values, this.get(row.key)!.values)
    // With the table's defaults, which are known only now.
    if (this.size(row.values) > rowMax) {
      this.delete(row.key)
      throw new TooLarge()
    }
  }
  /** Writes the columns named, and Mofu's record of the row. */
  update(row: Row, written: string[]) {
    const set = [...written.map(quote), '_mofu_version', '_mofu_metadata', ...(this.parent ? ['_mofu_bytes'] : [])].map((c) => `${c} = ?`).join(', ')
    this.sql.run(`update ${quote(this.name)} set ${set} where ${this.statements.where}`, ...written.map((c) => this.stored(c, row.values[c]!)), row.version, metadata(row), ...(this.parent ? [row.bytes ?? null] : []), ...row.key)
  }
  delete(key: Key) {
    this.sql.run(this.statements.delete, ...key)
  }
  /** What a row is counted as, where the table's defaults made it another than it was written as. */
  count(key: Key, bytes: number) {
    this.sql.run(`update ${quote(this.name)} set _mofu_bytes = ? where ${this.statements.where}`, bytes, ...key)
  }
  /** Adds to what follows a row. Its version is as it was: nobody is sent the row for it. */
  follow(key: Key, bytes: number) {
    this.sql.run(`update ${quote(this.name)} set _mofu_following = coalesce(_mofu_following, 0) + ? where ${this.statements.where}`, bytes, ...key)
  }
  /** The rows written after a version, oldest write first. They are read as they are gone through. */
  *since(version: number): Iterable<Row> {
    for (const row of this.sql.run(this.statements.since, version)) yield this.read(row)
  }
  isKey(key: unknown): key is Key {
    return Array.isArray(key) && key.length === this.key.length && key.every((v, i) => v !== null && fits(this.columns.get(this.key[i]!)!, v))
  }
  /** Whether a column says where a row is: one that never changes. */
  places(column: string): boolean {
    return this.key.includes(column) || column === this.partitionBy || this.by.includes(column)
  }
  /** The row that one with these values follows. */
  parentOf(values: Values): Row | undefined {
    const key = this.by.map((c) => values[c])
    return this.parent!.isKey(key) ? this.parent!.get(key) : undefined
  }
  /** The rows that follow one of the parent's. They are read as they are gone through. */
  *following(key: Key): Iterable<Row> {
    for (const row of this.sql.run(this.statements.following, ...key)) yield this.read(row)
  }
  deleteFollowing(key: Key) {
    this.sql.run(this.statements.deleteFollowing, ...key)
  }
  partitionOf(values: Values): Value {
    return this.partitionBy ? values[this.partitionBy]! : null
  }
  /** The rows of a partition that arrived at a version or before it, the newest first. They are read as they are gone through. */
  *arrived(partition: Value, through: number): Iterable<Row> {
    for (const row of this.sql.run(this.statements.arrived, ...(this.partitionBy ? [partition] : []), through)) yield this.read(row)
  }
  /** Those that arrived after a version, the oldest first. */
  *arrivedAfter(partition: Value, after: number): Iterable<Row> {
    for (const row of this.sql.run(this.statements.after, ...(this.partitionBy ? [partition] : []), after)) yield this.read(row)
  }
  greatest(): number {
    return (first(this.sql.run(`select max(_mofu_version) as v from ${quote(this.name)}`))!.v as number | null) ?? 0
  }

  private stored(column: string, value: Value) {
    return value !== null && this.columns.get(column)!.type === 'blob' ? fromBase64(value as string) : value
  }
  private read(row: Record<string, Value>): Row {
    const m = JSON.parse(row._mofu_metadata as string) as Metadata
    // What is kept of a column the definition no longer has is of no column now. It is left out here, and gone as the row is next written.
    const known = <T>(of: Record<string, T> = {}) => Object.fromEntries(Object.entries(of).filter(([c]) => this.columns.has(c)))
    const values: Values = {}
    for (const [c, { type }] of this.columns) values[c] = type === 'blob' && row[c] !== null ? toBase64(row[c] as unknown as Uint8Array | ArrayBuffer) : row[c]!
    return {
      key: this.key.map((c) => row[c]!),
      values,
      arrival: row._mofu_arrival as number,
      version: row._mofu_version as number,
      visibility: row._mofu_visibility === null ? null : (JSON.parse(row._mofu_visibility as string) as Visibility),
      gens: m.g,
      joined: m.j ?? [],
      wrote: known(m.v),
      restarted: known(m.r),
      edited: known(m.e),
      bytes: (row._mofu_bytes as number | null | undefined) ?? undefined,
      following: (row._mofu_following as number | null | undefined) ?? 0,
    }
  }
}

const metadata = (row: Row) => JSON.stringify({ g: row.gens, j: row.joined.length > 0 ? row.joined : undefined, v: some(row.wrote), r: some(row.restarted), e: some(row.edited) } satisfies Metadata)
