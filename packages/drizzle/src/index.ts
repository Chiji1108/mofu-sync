// The package that reads the app's tables from Drizzle. It makes a sync
// definition from the actor's Drizzle tables, and on a device says which
// of the device's tables hold it. `define` and the rules are built;
// `tables`, the device's side, is the proposed API as a declaration.

import { digest, type ColumnDefinition, type Definition, type TableDefinition } from '@mofu-sync/definition'
import { getTableConfig, type SQLiteColumn, type SQLiteTable } from 'drizzle-orm/sqlite-core'
import type { Tables } from '../../api/src/client.ts'
import type { Merged } from '../../api/src/merge.ts'

export type { Definition, Manifest } from '@mofu-sync/definition'

/** The app's Drizzle tables, by the names the app gives them. */
export type Schema = Record<string, SQLiteTable>

/** A column of one table. A column of another table is not one of these. */
type ColumnOf<T extends SQLiteTable> = T['_']['columns'][keyof T['_']['columns']]
/** A number that is never null. */
type NumberColumn = SQLiteColumn & { _: { data: number; notNull: true } }

/** What is said of one column: how changes to it meet. */
export type ColumnRule<C extends SQLiteColumn> = {
  readonly column: C
  readonly rule: ColumnDefinition['rule']
  /** For `merge`: the document's format. */
  readonly format?: Merged<any>
}

/**
 * A rule for a column where two values meet. Nothing said, the value that
 * arrives last stands. `reject` refuses a value made on an older one.
 * `server` leaves it to a function the server is given (`policy.decide`);
 * a device shows its own value until the server's arrives.
 */
export function onConflict<C extends SQLiteColumn>(column: C, rule: 'last' | 'reject' | 'server'): ColumnRule<C> {
  return { column, rule }
}
/** A counter: what is sent is how much was added. */
export function counter<C extends NumberColumn>(column: C): ColumnRule<C> {
  return { column, rule: 'counter' }
}
/** A column that merges as a document of a format. */
export function merge<C extends SQLiteColumn>(column: C, format: Merged<NonNullable<C['_']['data']>>): ColumnRule<C> {
  return { column, rule: 'merge', format }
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
   * it is kept from whoever its parent is kept from; and it is deleted
   * with its parent.
   */
  follows?: { table: S[Exclude<keyof S, K>]; by: ColumnOf<S[K]>[] }
  /** Rules for columns: a counter, a column that merges, or what to do when two values meet. */
  columns?: ColumnRule<ColumnOf<S[K]>>[]
}

/**
 * A definition where it is written. `S` is the type of the tables it was
 * made from; the server is given this. In memory it also holds the
 * formats of its merging columns; the manifest names them.
 */
export type Defined<S extends Schema> = Definition & { readonly schema: S; readonly formats: Merged<any>[] }

const sqliteTypes = ['integer', 'real', 'text', 'blob'] as const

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

    const key = config.primaryKeys[0]?.columns.map((c) => c.name) ?? config.columns.filter((c) => c.primary).map((c) => c.name)
    if (key.length === 0) no('a synced table has a primary key')
    keys.set(table, key)

    const said = new Map<string, ColumnRule<SQLiteColumn>>()
    for (const rule of options.columns ?? []) {
      const column = own(rule.column, 'a rule')
      if (said.has(column)) no(`"${column}" is given two rules`)
      if (key.includes(column)) no(`"${column}" is in the key, which never changes, so it takes no rule`)
      said.set(column, rule)
    }

    const columns = config.columns.map((c): ColumnDefinition => {
      const type = sqliteTypes.find((t) => t === c.getSQLType())
      if (!type) return no(`"${c.name}" is stored as ${c.getSQLType()}, which is not integer, real, text or blob`)
      const rule = said.get(c.name)
      if (rule?.rule === 'counter' && (type !== 'integer' || !c.notNull)) no(`"${c.name}" is a counter, so it is an integer that is never null`)
      if (!rule?.format) return { name: c.name, type, nullable: !c.notNull, rule: rule?.rule ?? 'last' }
      const { format } = rule
      if ((formats.get(format.format) ?? format) !== format && formats.get(format.format)!.merge !== format.merge) no(`two formats are named "${format.format}"`)
      formats.set(format.format, format)
      return { name: c.name, type, nullable: !c.notNull, rule: 'merge', format: format.format }
    })

    const partitionBy = options.partitionBy && own(options.partitionBy, 'the partition column')
    if (options.follows && (partitionBy || options.paged)) no('a table that follows another is held where its parent is, so it is neither divided nor paged itself')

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

  const manifest = { actor, tables }
  return { format: 1, digest: digest(manifest), manifest, schema, formats: [...formats.values()] }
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
