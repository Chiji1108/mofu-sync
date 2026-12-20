// The package that reads the app's tables from Drizzle. `synced` says of an
// actor's table that it is synced, and how; `define` makes a sync definition
// of the schema they are in. For a device's own queries it gives the order
// rows arrived in, and which are not answered yet.

import { digest, Rejected, type ColumnDefinition, type Definition, type Reference, type TableDefinition } from '@mofu-sync/definition'
import { getTableColumns, is, sql, type SQL } from 'drizzle-orm'
import { getTableConfig, SQLiteTable, type SQLiteColumn } from 'drizzle-orm/sqlite-core'
import type { Merged, Payload } from '@mofu-sync/definition/merge'

export { Rejected, type Definition, type Manifest, type Reference } from '@mofu-sync/definition'
export { copy, type Actors, type Bound, type Copy } from './copy.ts'

/** The app's Drizzle tables, by the names the app gives them. */
export type Schema = Record<string, SQLiteTable>

/** A column of one table. A column of another table is not one of these. */
type ColumnOf<T extends SQLiteTable> = T['_']['columns'][keyof T['_']['columns']]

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
 * What is told by operations is never null: there would be nothing to add to.
 */
export type Strategy<V> = ValueStrategy<V> | (NonNullable<V> extends Uint8Array ? Payload : never) | (null extends V ? never : OperationStrategy<V>)
type AnyStrategy = ValueStrategy<any> | OperationStrategy<any> | Payload
/** Says what the column must hold, for the type checker alone. */
type Holding<V> = { readonly holds?: (value: V) => void }
/** A value: each write is sent, and the actor resolves it. */
export type ValueStrategy<V> = Holding<V> & { readonly representation: 'value'; readonly resolution: Resolution; readonly of?: 'number' | 'boolean' }
/** What is sent is what was done to the value, not the value. */
export type OperationStrategy<V> = Holding<V> & { readonly representation: 'counter' | 'set' | 'map' }

const value = <V>(resolution: Resolution, of?: 'number' | 'boolean'): ValueStrategy<V> => ({ representation: 'value', resolution, ...(of && { of }) })

const overwrite: Resolution = ({ incoming }) => incoming

/**
 * A value, and how the actor resolves each write of it: by a function of the
 * app's own, or by one of those that are ready made. A column nothing is said
 * of takes what arrives.
 */
export const resolve = Object.assign(<V>(resolution: (write: Resolving<V>) => V | Rejected): ValueStrategy<V> => value(resolution), {
  /** A write made without sight of the value held is refused. */
  rejectConflict: (): ValueStrategy<any> => value(({ incoming, conflict }) => (conflict ? reject('it was changed meanwhile') : incoming)),
  /**
   * The one edited later stands, by the clocks of the devices that wrote them. A device whose clock is wrong may win or lose where
   * it should not, so it is not a promise of the true order.
   */
  latestEdit: (): ValueStrategy<any> => value('latestEdit'),
  /**
   * The first value the actor is given stands: one that arrives is written only where
   * the column holds null. A column that is never null keeps what its row was made with.
   */
  first: (): ValueStrategy<any> => value(({ current, incoming }) => current ?? incoming),
  /** A number that only rises: the greater of what is held and what arrives. */
  max: (): ValueStrategy<number> => value(({ current, incoming }) => Math.max(current, incoming), 'number'),
  /** A number that only falls: the lesser of what is held and what arrives. */
  min: (): ValueStrategy<number> => value(({ current, incoming }) => Math.min(current, incoming), 'number'),
  /** True once any write says so. */
  any: (): ValueStrategy<boolean> => value(({ current, incoming }) => current || incoming, 'boolean'),
  /** True only while every write says so. */
  all: (): ValueStrategy<boolean> => value(({ current, incoming }) => current && incoming, 'boolean'),
})

/**
 * A reference to an attachment, in a text column
 * (`text({ mode: 'json' }).$type<Reference>()`). The row is sent in its
 * turn and the bytes beside it, so another device may have the row
 * before the file. The actor takes a reference only to an attachment it
 * was told of, from someone who may read it.
 */
export const attachment = (): ValueStrategy<Reference<any> | null> & { readonly attachment: true } => ({ ...value(overwrite), attachment: true })
/** A counter: what is sent is how much was added. */
export const counter = (): OperationStrategy<number> => ({ representation: 'counter' })
/** A set, stored as a JSON array: what is sent is the elements added and removed. */
export const set = (): OperationStrategy<(string | number)[]> => ({ representation: 'set' })
/** A map, stored as a JSON object: what is sent is the keys set and removed. */
export const map = (): OperationStrategy<Record<string, string | number | boolean | null>> => ({ representation: 'map' })

type Columns<T extends SQLiteTable> = T['_']['columns']

/** How a table is synced. Its name, columns and key are read from the Drizzle table. */
export type Sync<T extends SQLiteTable> = {
  /** The column that says which partition a row is in. It never changes. */
  partitionBy?: ColumnOf<T>
  /** Held by the page: the newest rows, and older ones as a device asks. */
  paged?: boolean
  /**
   * The row each row of this table belongs to, and the column that holds its
   * key, or the columns in the order of that key. A row is held where its parent is held, by partition and by page;
   * it is hidden from whoever its parent is hidden from; and it is deleted
   * with its parent.
   */
  parent?: { table: AnySynced; by: ColumnOf<T> | ColumnOf<T>[] }
  /** The strategy of each column that is not a plain value: a counter, a document, how writes are resolved. */
  columnStrategies?: { [C in keyof Columns<T> & keyof T['$inferSelect']]?: Strategy<T['$inferSelect'][C]> }
}

declare const brand: unique symbol
/** A table that is synced. To Drizzle it is the table it was. */
export type Synced<T extends SQLiteTable> = T & { readonly [brand]: true }
export type AnySynced = Synced<SQLiteTable>

/** What was said of a table is kept on it, under a name of Mofu's own that every copy of this package knows. */
const said = Symbol.for('mofu:sync')
const syncOf = (table: object) => (table as { [said]?: Sync<SQLiteTable> })[said]

/**
 * This table is synced, and how. What comes back is the very table it was
 * given, so Drizzle and Drizzle Kit see no difference. A table that is not
 * given to this is the actor's alone.
 */
export function synced<T extends SQLiteTable>(table: T, sync: Sync<T> | ((columns: Columns<T>) => Sync<T>) = {}): Synced<T> {
  if (syncOf(table)) throw new Error(`${getTableConfig(table).name}: it was given to \`synced\` already`)
  return Object.defineProperty(table, said, { value: typeof sync === 'function' ? sync(getTableColumns(table) as Columns<T>) : sync }) as Synced<T>
}

/** Of what a schema file exports, the tables. */
export type TablesOf<S> = { [K in keyof S as S[K] extends SQLiteTable ? K : never]: S[K] extends SQLiteTable ? S[K] : never }
type SyncedIn<S> = { [K in keyof S]: S[K] extends AnySynced ? K : never }[keyof S]

/**
 * A definition where it is written. `S` is the type of the tables it was
 * made from, and `K` names those that are synced; the server is given this. Beside the contract it holds what
 * is the server's alone: how each value column is resolved, where a
 * value that arrives is not simply written, by the table's and the column's names; and the formats of
 * its payload columns, which the manifest names.
 */
export type Defined<S extends Schema, K extends keyof S = keyof S> = Definition & {
  readonly schema: S
  /** For the type checker alone. */
  readonly synced?: K
  readonly resolutions: Record<string, Record<string, Resolution>>
  readonly formats: Merged[]
}

const sqliteTypes = ['integer', 'real', 'text', 'blob'] as const

/** The most columns a synced table may have. One fewer where rows of another table follow its rows, and one fewer where its rows follow another's. */
export const maxColumns = 96

/**
 * A sync definition: a kind of sync actor, by its name, and its tables. Those
 * given to `synced` are synced, and any other is the actor's alone. What else the
 * schema file exports is passed over. The server imports what
 * this gives; `mofu generate` writes it out for every client. What the
 * tables cannot be synced as is an error here, when the file is loaded.
 */
export function define<S extends Record<string, unknown>>(actor: string, exported: S): Defined<TablesOf<S>, SyncedIn<TablesOf<S>>> {
  const schema = Object.fromEntries(Object.entries(exported).filter(([, t]) => is(t, SQLiteTable))) as Schema
  const theirs = Object.values(schema).flatMap((table) => {
    const options = syncOf(table)
    return options ? [{ table, options }] : []
  })
  // The name becomes a name in each platform's generated file.
  if (!/^[a-z][A-Za-z0-9]*$/.test(actor)) throw new Error(`An actor's name starts with a small letter and holds letters and digits: "${actor}"`)

  const formats = new Map<string, Merged>()
  const resolutions: Record<string, Record<string, Resolution>> = {}
  const tables: TableDefinition[] = []
  const keys = new Map<SQLiteTable, string[]>()

  for (const { table, options } of theirs) {
    const config = getTableConfig(table)
    const no = (what: string): never => {
      throw new Error(`${config.name}: ${what}`)
    }
    /** A column's name, once it is known to be this table's. */
    const own = (column: SQLiteColumn, as: string) => (column.table === table ? column.name : no(`${as} is "${column.name}", a column of another table`))

    const key = keyOf(table).map((c) => c.name)
    if (key.length === 0) no('a synced table has a primary key')
    keys.set(table, key)

    const strategies = new Map<string, AnyStrategy>()
    for (const [property, strategy] of Object.entries(options.columnStrategies ?? {}) as [string, AnyStrategy][]) {
      const column = getTableColumns(table)[property]
      if (!column) no(`it has no column "${property}"`)
      const { name } = column!
      if (key.includes(name)) no(`"${name}" is in the key, which never changes, so it takes no strategy`)
      strategies.set(name, strategy)
    }

    const columns = config.columns.map((c): ColumnDefinition => {
      const type = sqliteTypes.find((t) => t === c.getSQLType())
      if (!type) return no(`"${c.name}" is stored as ${c.getSQLType()}, which is not integer, real, text or blob`)
      // The server keeps columns of its own on a synced table, and tells them by their names.
      if (c.name.startsWith('_mofu_')) no(`"${c.name}" begins with _mofu_, which are the names of Mofu's own columns`)
      const at = { name: c.name, type, nullable: !c.notNull }
      const strategy = strategies.get(c.name)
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
      is('a document, so it is a blob', type === 'blob')
      if ((formats.get(strategy.format) ?? strategy) !== strategy && formats.get(strategy.format)!.merge !== strategy.merge) no(`two formats are named "${strategy.format}"`)
      formats.set(strategy.format, strategy)
      return { ...at, representation: 'payload', format: strategy.format }
    })

    const partitionBy = options.partitionBy && own(options.partitionBy, 'the partition column')
    if (options.partitionBy && !options.partitionBy.notNull) no(`"${partitionBy}" says which partition a row is in, so it is never null`)
    if (partitionBy && strategies.has(partitionBy)) no(`"${partitionBy}" says which partition a row is in, which never changes, so it takes no strategy`)
    if (options.parent && (partitionBy || options.paged)) no('a table that has a parent is held where its parent is, so it is neither partitioned nor paged itself')
    const by = [options.parent?.by ?? []].flat()
    // A device names a row, its partition and the row it follows by these, as JSON, which holds no bytes.
    const names = new Set([...key, ...(partitionBy ? [partitionBy] : []), ...by.map((c) => c.name)])
    for (const c of columns) if (c.type === 'blob' && names.has(c.name)) no(`"${c.name}" is bytes, and the key, the partition column and a column that holds the parent's key are not`)

    tables.push({
      name: config.name,
      key,
      columns,
      ...(partitionBy ? { partitionBy } : {}),
      paged: options.paged ?? false,
      ...(options.parent ? { parent: { table: getTableConfig(options.parent.table).name, by: by.map((c) => own(c, 'a column that holds the parent\'s key')) } } : {}),
    })
  }

  // A parent is known only once every table has been read.
  for (const { table, options } of theirs) {
    if (!options.parent) continue
    const parent = keys.get(options.parent.table)
    const child = getTableConfig(table).name
    if (!parent) throw new Error(`${child}: its parent, ${getTableConfig(options.parent.table).name}, is not a synced table of this schema`)
    const by = [options.parent.by].flat().length
    if (parent.length !== by) throw new Error(`${child}: the parent's key has ${parent.length} column(s), and \`by\` names ${by}`)
  }
  // Every chain ends at a row that follows none, which says where all of it is held.
  const follows = new Map(tables.map((t) => [t.name, t.parent?.table]))
  for (const { name } of tables) {
    const seen = new Set<string>()
    for (let of: string | undefined = name; of; of = follows.get(of)) {
      if (seen.has(of)) throw new Error(`${name}: it is its own parent, or its parent's`)
      seen.add(of)
    }
  }

  // SQLite on the server takes 100 columns in a table. Four of them are Mofu's on every synced table. Where rows follow a
  // table's rows it counts them in one more, and where a table follows another it keeps each row's size in one more.
  for (const t of tables) {
    const most = maxColumns - (t.parent ? 1 : 0) - (tables.some((other) => other.parent?.table === t.name) ? 1 : 0)
    if (t.columns.length > most) throw new Error(`${t.name}: it has ${t.columns.length} columns, and here a synced table has at most ${most}`)
  }

  const manifest = { actor, tables }
  return { format: 1, digest: digest(manifest), manifest, schema: schema as TablesOf<S>, resolutions, formats: [...formats.values()] }
}

/** A table's key columns, in the key's order. */
function keyOf(table: SQLiteTable): SQLiteColumn[] {
  const { columns, primaryKeys } = getTableConfig(table)
  return primaryKeys[0]?.columns ?? columns.filter((c) => c.primary)
}

/**
 * The order in which rows reached the sync actor, for a query of the app's on
 * a device: to select, to order by, or to compare. `actor` is the column that
 * holds the id of the row's sync actor, and has the name of its kind. Null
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
export function isPending<T extends SQLiteTable>(table: T, actor: ColumnOf<T>): SQL<boolean> {
  return sql`exists (select 1 from "mofu_rows" where ${recordOf(table, actor)} and "mofu_rows"."pending" is not null)`.mapWith(Boolean)
}

const text = (x: string) => `'${x.replaceAll("'", "''")}'`
/** Which of Mofu's records is the row's. */
function recordOf<T extends SQLiteTable>(table: T, actor: ColumnOf<T>): SQL {
  // Drizzle leaves the table's name off a column it finds in what a query of one table selects, and one
  // called `key` would be Mofu's. Inside an expression of its own it is written in full.
  const own = (column: SQLiteColumn) => sql`${column}`
  // As Mofu writes it: the key's columns but for the actor's, each as SQLite quotes it.
  const key = sql.join(keyOf(table).filter((c) => c.name !== actor.name).map((c) => sql`quote(${own(c)})`), sql` || ',' || `)
  // Its name in the database, where the query calls it by another.
  const held = (table as unknown as Record<symbol, string>)[Symbol.for('drizzle:OriginalName')]!
  return sql`"mofu_rows"."actor" = ${sql.raw(text(`${actor.name}/`))} || ${own(actor)} and "mofu_rows"."table" = ${sql.raw(text(held))} and "mofu_rows"."key" = ${key}`
}
