// What one sync actor keeps of another's rows, said once for both: a part of what is synced where, as `synced` and `define` are,
// and of no platform. A trial, and not yet a part of what Mofu promises. The actors that send and take it are the server's.

import { getTableColumns } from 'drizzle-orm'
import { getTableConfig, type SQLiteColumn, type SQLiteTable } from 'drizzle-orm/sqlite-core'

type ColumnsOf<T extends SQLiteTable> = T['_']['columns']
/** The columns of `F` that hold what a column of `T` holds. */
type Holding<F extends SQLiteTable, T extends SQLiteTable, P extends keyof ColumnsOf<T>> = {
  [C in keyof ColumnsOf<F>]: ColumnsOf<F>[C]['_']['data'] extends ColumnsOf<T>[P]['_']['data'] ? ColumnsOf<F>[C] : never
}[keyof ColumnsOf<F>]

export type Copy = {
  readonly name: string
  readonly from: SQLiteTable
  readonly into: SQLiteTable
  /** In the names SQLite has: the column of `from` that names the actor, that of `into` that names where a row is from, and each column of `into` with the one it is of. */
  readonly actor: string
  readonly source: string
  readonly columns: readonly (readonly [to: string, from: string])[]
  /** For the actor at either end: the namespace of the one at the other. */
  with(actors: Actors): Bound
}
/** Where the actors of a kind are found by their names: a Durable Object namespace is one. */
export type Actors = { getByName(name: string): unknown }
export type Bound = { copy: Copy; actors: Actors }

const fail = (what: string): never => {
  throw new Error(what)
}
const nameOf = (table: SQLiteTable) => getTableConfig(table).name
const keyOf = (table: SQLiteTable) => {
  const { primaryKeys, columns } = getTableConfig(table)
  return primaryKeys[0]?.columns.map((c) => c.name) ?? columns.filter((c) => c.primary).map((c) => c.name)
}

/**
 * Rows of `from` are kept as rows of `into`, in the actor that `actor` names: one row for each that names it. `source` is the column
 * of `into` that says which actor a row is from, and `columns` says each other column of `into` by the column of `from` it holds.
 * The key of `into` is `source` and the key of `from`, but for `actor`: so rows of two actors are never one.
 */
export function copy<F extends SQLiteTable, T extends SQLiteTable>(name: string, of: {
  from: F
  into: T
  actor: ColumnsOf<F>[keyof ColumnsOf<F>]
  source: ColumnsOf<T>[keyof ColumnsOf<T>]
  columns: { [P in keyof ColumnsOf<T>]?: Holding<F, T, P> }
}): Copy {
  const told = `the copy "${name}"`
  const own = (c: SQLiteColumn, table: SQLiteTable, what: string) => (c.table === table ? c : fail(`${told}: ${what} is a column of "${nameOf(c.table as SQLiteTable)}", and not of "${nameOf(table)}"`))
  const to = getTableColumns(of.into) as Record<string, SQLiteColumn>
  const by = own(of.actor, of.from, '`actor`')
  const source = own(of.source, of.into, '`source`')
  const columns = Object.entries(of.columns as Record<string, SQLiteColumn>).map(([property, from]) => {
    const into = to[property] ?? fail(`${told}: "${nameOf(of.into)}" has no column "${property}"`)
    own(from, of.from, `what "${property}" holds`)
    if (into === source) fail(`${told}: \`source\` is written by Mofu, and holds no column`)
    if (into.notNull && !from.notNull) fail(`${told}: "${property}" is never null, and "${from.name}" may be`)
    return [into.name, from.name] as const
  })
  const held = new Map(columns)
  for (const c of Object.values(to)) if (c !== source && c.notNull && !c.hasDefault && !held.has(c.name)) fail(`${told}: "${c.name}" of "${nameOf(of.into)}" is given no value`)
  // What tells two rows of `from` apart tells their copies apart, and the actor they are from tells apart those of two actors.
  const key = new Set(keyOf(of.into))
  // The column that names the actor is the same in every row it has, and tells none apart.
  const theirs = keyOf(of.from).filter((c) => c !== by.name)
  const kept = columns.filter(([, from]) => theirs.includes(from)).map(([into]) => into)
  if (!key.has(source.name) || kept.length !== theirs.length || key.size !== kept.length + 1 || kept.some((c) => !key.has(c))) {
    fail(`${told}: the key of "${nameOf(of.into)}" is \`source\` and the columns that hold the key of "${nameOf(of.from)}" but for \`actor\`, and nothing else`)
  }
  const made: Copy = { name, from: of.from, into: of.into, actor: by.name, source: source.name, columns, with: (actors) => ({ copy: made, actors }) }
  return made
}
