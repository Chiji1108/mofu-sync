// The package that reads the app's tables from Drizzle. It makes a sync
// definition from the actor's Drizzle tables, and on a device says which
// of the device's tables hold it, and gives the order their rows arrived in
// and which are not answered yet.
// `define`, the column strategies, `arrival` and `pending` are built; `tables` is the
// proposed API as a declaration.

import { digest, type ColumnDefinition, type Definition, type Reference, type TableDefinition } from '@mofu-sync/definition'
import { sql, type SQL } from 'drizzle-orm'
import { getTableConfig, type SQLiteColumn, type SQLiteTable } from 'drizzle-orm/sqlite-core'
import type { Tables } from '../../api/src/client.ts'
import type { Merged, Payload } from '../../api/src/merge.ts'

export type { Definition, Manifest, Reference } from '@mofu-sync/definition'

/** The app's Drizzle tables, by the names the app gives them. */
export type Schema = Record<string, SQLiteTable>

/** A column of one table. A column of another table is not one of these. */
type ColumnOf<T extends SQLiteTable> = T['_']['columns'][keyof T['_']['columns']]

/**
 * What becomes of a value written without sight of the one held.
 * `overwrite`: it is written over the one held. `reject`: it is refused.
 * `latestEdit`: the one edited later stands, by the clocks of the devices
 * that wrote them. A device whose clock is wrong may win or lose where it
 * should not, so it is not a promise of the true order.
 */
export type OnConflict = 'overwrite' | 'reject' | 'latestEdit'
/** A write refused, with the reason the person is told. */
export class Rejected {
  readonly reason: string
  constructor(reason: string) {
    this.reason = reason
  }
}
/** Refuse a write: what a column's resolution gives back, or the app's check on a row. */
export const reject = (reason: string): Rejected => new Rejected(reason)

/** One write of a value column, as its resolution is given it. */
export type Resolving<V> = {
  /** What the column holds now. */
  current: V
  /** What the device wrote. */
  incoming: V
  /** Whether the column changed after what the device had seen, by another's hand. */
  conflict: boolean
}
/**
 * How the actor resolves a write to a value column: a function of what is
 * held and what arrives, which gives the value the column holds after it, or
 * refuses the write. It is asked of every write a device sends, in the order
 * they were made, and not where a row is made nor of what the server itself
 * writes. It sees values only, and must give the same answer for the same
 * ones. No device is told it: it is no part of the contract.
 *
 * `latestEdit` is the one that is no such function: it needs the time of each
 * edit, which the actor keeps for the columns that ask for it.
 */
export type Resolution<V = any> = ((write: Resolving<V>) => V | Rejected) | 'latestEdit'

/**
 * How one column is synced: how a write is represented, which every
 * device agrees on, and for a value how the actor resolves it, which is
 * the actor's alone. `V` is what the column must hold.
 */
export type Strategy<V> = ValueStrategy<V> | OperationStrategy<NonNullable<V>> | Payload<NonNullable<V>>
/** Says what the column must hold, for the type checker alone. */
type Holding<V> = { readonly holds?: (value: V) => void }
/** A value: each write is sent, and the actor resolves it. */
export type ValueStrategy<V> = Holding<V> & { readonly representation: 'value'; readonly resolution: Resolution; readonly of?: 'number' | 'boolean' }
/** What is sent is what was done to the value, not the value. */
export type OperationStrategy<V> = Holding<V> & { readonly representation: 'counter' | 'set' | 'map' }

const value = <V>(resolution: Resolution, of?: 'number' | 'boolean'): ValueStrategy<V> => ({ representation: 'value', resolution, ...(of && { of }) })

/** A value, and the app's own function that resolves each write of it. The strategies below are such functions, ready made. */
export const resolve = <V>(resolution: (write: Resolving<V>) => V | Rejected): ValueStrategy<V> => value(resolution)

const overwrite: Resolution = ({ incoming }) => incoming
const onConflicts: Record<OnConflict, Resolution> = {
  overwrite,
  reject: ({ incoming, conflict }) => (conflict ? reject('it was changed meanwhile') : incoming),
  latestEdit: 'latestEdit',
}

/**
 * A value: each write is sent, and the actor resolves it. Nothing said,
 * one that arrives is written over the one held (`overwrite`). It is what
 * a column is with nothing said of it.
 */
export const replace = (options: { onConflict?: OnConflict } = {}): ValueStrategy<any> => value(onConflicts[options.onConflict ?? 'overwrite'])
/**
 * A reference to an attachment, in a text column
 * (`text({ mode: 'json' }).$type<Reference>()`). The row is sent in its
 * turn and the bytes beside it, so another device may have the row
 * before the file. The actor takes a reference only to an attachment it
 * was told of, from someone who may read it.
 */
export const attachment = (options: { onConflict?: OnConflict } = {}): ValueStrategy<Reference<any> | null> & { readonly attachment: true } => ({ ...value(onConflicts[options.onConflict ?? 'overwrite']), attachment: true })
/**
 * The first value the actor is given stands: one that arrives is written only where
 * the column holds null. A column that is never null keeps what its row was made with.
 */
export const first = (): ValueStrategy<any> => value(({ current, incoming }) => current ?? incoming)
/** A number that only rises: the greater of what is held and what arrives. */
export const max = (): ValueStrategy<number> => value(({ current, incoming }) => Math.max(current, incoming), 'number')
/** A number that only falls: the lesser of what is held and what arrives. */
export const min = (): ValueStrategy<number> => value(({ current, incoming }) => Math.min(current, incoming), 'number')
/** True once any write says so. */
export const any = (): ValueStrategy<boolean> => value(({ current, incoming }) => current || incoming, 'boolean')
/** True only while every write says so. */
export const all = (): ValueStrategy<boolean> => value(({ current, incoming }) => current && incoming, 'boolean')
/** A counter: what is sent is how much was added. */
export const counter = (): OperationStrategy<number> => ({ representation: 'counter' })
/** A set, stored as a JSON array: what is sent is the elements added and removed. */
export const set = (): OperationStrategy<(string | number)[]> => ({ representation: 'set' })
/** A map, stored as a JSON object: what is sent is the keys set and removed. */
export const map = (): OperationStrategy<Record<string, string | number | boolean | null>> => ({ representation: 'map' })

/** What is said of one column. */
export type ColumnStrategy<C extends SQLiteColumn> = { readonly column: C; readonly strategy: Strategy<any> }

/** The strategy of a column. A column nothing is said of is `replace()`. */
export function column<C extends SQLiteColumn>(column: C, strategy: Strategy<C['_']['notNull'] extends true ? C['_']['data'] : C['_']['data'] | null>): ColumnStrategy<C> {
  return { column, strategy }
}

/** What is said of one synced table. Its name, columns and key are read from the Drizzle table. */
export type TableOptions<S extends Schema, K extends keyof S> = {
  /** The column that says which partition a row is in. It never changes. */
  partitionBy?: ColumnOf<S[K]>
  /** Held by the page: the newest rows, and older ones as a device asks. */
  paged?: boolean
  /**
   * The row each row of this table follows, and the columns that hold its
   * key. A row is held where its parent is held, by partition and by page;
   * it excludes whoever its parent excludes; and it is deleted
   * with its parent.
   */
  follows?: { table: S[Exclude<keyof S, K>]; by: ColumnOf<S[K]>[] }
  /** The strategy of each column that is not a plain value: a counter, a document, how writes are resolved. */
  columns?: ColumnStrategy<ColumnOf<S[K]>>[]
}

/**
 * A definition where it is written. `S` is the type of the tables it was
 * made from; the server is given this. Beside the contract it holds what
 * is the server's alone: how each value column is resolved, where a
 * value that arrives is not simply written, by the table's and the column's names; and the formats of
 * its payload columns, which the manifest names.
 */
export type Defined<S extends Schema> = Definition & {
  readonly schema: S
  readonly resolutions: Record<string, Record<string, Resolution>>
  readonly formats: Merged<any>[]
}

const sqliteTypes = ['integer', 'real', 'text', 'blob'] as const

/** The most columns a synced table may have. */
export const maxColumns = 96

/**
 * A sync definition, from the tables of one kind of sync actor. A table
 * not named in `tables` is the actor's alone. The server imports what
 * this gives; `mofu generate` writes it out for every client. What the
 * tables cannot be synced as is an error here, when the file is loaded.
 */
export function define<S extends Schema>(definition: {
  /** The name of this kind of sync actor. */
  actor: string
  /** The actor's tables, as Drizzle declares them. */
  schema: S
  /** The tables that are synced. */
  tables: { [K in keyof S]?: TableOptions<S, K> }
}): Defined<S> {
  const { actor, schema } = definition
  // The name becomes a name in each platform's generated file.
  if (!/^[a-z][A-Za-z0-9]*$/.test(actor)) throw new Error(`An actor's name starts with a small letter and holds letters and digits: "${actor}"`)

  const formats = new Map<string, Merged<any>>()
  const resolutions: Record<string, Record<string, Resolution>> = {}
  const tables: TableDefinition[] = []
  const keys = new Map<SQLiteTable, string[]>()

  for (const [name, options] of Object.entries(definition.tables) as [string, TableOptions<S, string>][]) {
    const table = schema[name]
    if (!table) throw new Error(`"${name}" is not one of the schema's tables`)
    const config = getTableConfig(table)
    const no = (what: string): never => {
      throw new Error(`${config.name}: ${what}`)
    }
    /** A column's name, once it is known to be this table's. */
    const own = (column: SQLiteColumn, as: string) => (column.table === table ? column.name : no(`${as} is "${column.name}", a column of another table`))

    // SQLite on the server takes 100 columns in a table, and four of them are Mofu's.
    if (config.columns.length > maxColumns) no(`a synced table has at most ${maxColumns} columns, and this one has ${config.columns.length}`)
    const key = keyOf(table).map((c) => c.name)
    if (key.length === 0) no('a synced table has a primary key')
    keys.set(table, key)

    const said = new Map<string, Strategy<any>>()
    for (const { column, strategy } of options.columns ?? []) {
      const name = own(column, 'a strategy')
      if (said.has(name)) no(`"${name}" is given two strategies`)
      if (key.includes(name)) no(`"${name}" is in the key, which never changes, so it takes no strategy`)
      said.set(name, strategy)
    }

    const columns = config.columns.map((c): ColumnDefinition => {
      const type = sqliteTypes.find((t) => t === c.getSQLType())
      if (!type) return no(`"${c.name}" is stored as ${c.getSQLType()}, which is not integer, real, text or blob`)
      const at = { name: c.name, type, nullable: !c.notNull }
      const strategy = said.get(c.name)
      if (!strategy) return { ...at, representation: 'value' }
      const is = (what: string, ok: boolean) => ok || no(`"${c.name}" is ${what}`)
      if (strategy.representation === 'value') {
        const { resolution, of } = strategy
        if (of === 'number') is('resolved as a number, so it is an integer or a real that is never null', (type === 'integer' || type === 'real') && c.notNull)
        if (of === 'boolean') is('resolved as true or false, so it is an integer that is never null', type === 'integer' && c.notNull)
        if (resolution !== overwrite) (resolutions[config.name] ??= {})[c.name] = resolution
        if (!('attachment' in strategy)) return { ...at, representation: 'value' }
        is('an attachment, so it is text', type === 'text')
        return { ...at, representation: 'value', attachment: true }
      }
      if (strategy.representation === 'counter') is('a counter, so it is an integer that is never null', type === 'integer' && c.notNull)
      if (strategy.representation === 'set' || strategy.representation === 'map') is(`a ${strategy.representation}, so it is text that is never null`, type === 'text' && c.notNull)
      if (strategy.representation !== 'payload') return { ...at, representation: strategy.representation }
      if ((formats.get(strategy.format) ?? strategy) !== strategy && formats.get(strategy.format)!.merge !== strategy.merge) no(`two formats are named "${strategy.format}"`)
      formats.set(strategy.format, strategy)
      return { ...at, representation: 'payload', format: strategy.format }
    })

    const partitionBy = options.partitionBy && own(options.partitionBy, 'the partition column')
    if (options.partitionBy && !options.partitionBy.notNull) no(`"${partitionBy}" says which partition a row is in, so it is never null`)
    if (partitionBy && said.has(partitionBy)) no(`"${partitionBy}" says which partition a row is in, which never changes, so it takes no strategy`)
    if (options.follows && (partitionBy || options.paged)) no('a table that follows another is held where its parent is, so it is neither partitioned nor paged itself')

    tables.push({
      name: config.name,
      key,
      columns,
      ...(partitionBy ? { partitionBy } : {}),
      paged: options.paged ?? false,
      ...(options.follows ? { follows: { table: getTableConfig(options.follows.table).name, by: options.follows.by.map((c) => own(c, 'a column that holds the parent\'s key')) } } : {}),
    })
  }

  // A parent is known only once every table has been read.
  for (const [name, options] of Object.entries(definition.tables) as [string, TableOptions<S, string>][]) {
    if (!options.follows) continue
    const parent = keys.get(options.follows.table)
    const child = getTableConfig(schema[name]!).name
    if (!parent) throw new Error(`${child}: the table it follows, ${getTableConfig(options.follows.table).name}, is not synced`)
    if (parent.length !== options.follows.by.length) throw new Error(`${child}: the parent's key has ${parent.length} column(s), and \`by\` names ${options.follows.by.length}`)
  }
  // Every chain ends at a row that follows none, which says where all of it is held.
  const follows = new Map(tables.map((t) => [t.name, t.follows?.table]))
  for (const { name } of tables) {
    const seen = new Set<string>()
    for (let of: string | undefined = name; of; of = follows.get(of)) {
      if (seen.has(of)) throw new Error(`${name}: it follows itself, or what follows it`)
      seen.add(of)
    }
  }

  const manifest = { actor, tables }
  return { format: 1, digest: digest(manifest), manifest, schema, resolutions, formats: [...formats.values()] }
}

/** A table's key columns, in the key's order. */
function keyOf(table: SQLiteTable): SQLiteColumn[] {
  const { columns, primaryKeys } = getTableConfig(table)
  return primaryKeys[0]?.columns ?? columns.filter((c) => c.primary)
}

/** One kind of sync actor a device holds, and where its rows are in the device's tables. */
export type Holds<S extends Schema> = {
  /** The generated definition. */
  definition: Definition
  /**
   * The column, in each of the device's tables for this definition, that
   * holds the name of the sync actor a row belongs to. A device holds
   * many actors in one table; an actor's own table has no such column.
   */
  actor: string
  /** Rows that were in a table before it was first synced: sent and merged, or removed. */
  existing?: { [K in keyof S]?: 'keep' | 'replace' }
}

/**
 * The device's tables for each definition, found by their names. That
 * they match (the key, each column's type, the actor column) is checked
 * against the database when it is opened. Not built.
 */
export declare function tables<S extends Schema>(schema: S, holds: Holds<S>[]): Tables<S>

/**
 * The order in which rows reached the sync actor, for a query of the app's on
 * a device: to select, to order by, or to compare. `actor` is the column that
 * holds the name of the row's sync actor, as it was named to `tables`. Null
 * where the actor has not confirmed the row yet. It is for reading, and for
 * tables that are synced.
 */
export function arrival<T extends SQLiteTable>(table: T, actor: ColumnOf<T>): SQL<number | null> {
  return sql<number | null>`(select "mofu_rows"."arrival" from "mofu_rows" where ${recordOf(table, actor)})`
}

/**
 * Whether the app has written the row and the sync actor has not answered yet,
 * for a query of the app's on a device: to select, or to filter by. `actor` is as it
 * is for `arrival`. It is true from the write until the result arrives, sent or
 * not. A row the app deleted is not in its table to ask of: `pending` of
 * `mofu()` counts those too. It is for reading, and for tables that are synced.
 */
export function pending<T extends SQLiteTable>(table: T, actor: ColumnOf<T>): SQL<boolean> {
  return sql`exists (select 1 from "mofu_rows" where ${recordOf(table, actor)} and "mofu_rows"."pending" is not null)`.mapWith(Boolean)
}

/** Which of Mofu's records is the row's. */
function recordOf<T extends SQLiteTable>(table: T, actor: ColumnOf<T>): SQL {
  // Drizzle leaves the table's name off a column it finds in what a query of one table selects, and one
  // called `key` would be Mofu's. Inside an expression of its own it is written in full.
  const own = (column: SQLiteColumn) => sql`${column}`
  // As Mofu writes it: the key's columns but for the actor's, each as SQLite quotes it.
  const key = sql.join(keyOf(table).filter((c) => c.name !== actor.name).map((c) => sql`quote(${own(c)})`), sql` || ',' || `)
  // Its name in the database, where the query calls it by another.
  const held = (table as unknown as Record<symbol, string>)[Symbol.for('drizzle:OriginalName')]!
  return sql`"mofu_rows"."actor" = ${own(actor)} and "mofu_rows"."table" = ${sql.raw(`'${held.replaceAll("'", "''")}'`)} and "mofu_rows"."key" = ${key}`
}
