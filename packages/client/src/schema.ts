import type { Definition } from '@mofu-sync/definition'
import type { Value, Values } from '@mofu-sync/server'
import { fromHex } from './table.ts'

/** What is read of a Drizzle column. Nothing of Drizzle is imported: an app has its own copy of it. */
type Column = {
  readonly name: string
  readonly notNull: boolean
  readonly primary: boolean
  readonly isUnique: boolean
  readonly default: unknown
  getSQLType(): string
  mapFromDriverValue(value: unknown): unknown
  mapToDriverValue(value: unknown): unknown
}
const read = <T>(table: object, what: string) => (table as Record<symbol, T>)[Symbol.for(`drizzle:${what}`)]
const nameOf = (table: object) => read<string>(table, 'Name') ?? fail('a table is given as Drizzle declares it')
const columnsOf = (table: object) => Object.entries(read<Record<string, Column>>(table, 'Columns')!)
const fail = (what: string): never => {
  throw new Error(what)
}

/** The app's tables that are synced, between what the app has of a row, by Drizzle, and what SQLite holds. */
export class Tables {
  private tables = new Map<string, { property: string; columns: [property: string, column: Column][] }>()
  /** How every table of the app's is, as text: another, where a migration changes one. */
  readonly form: string

  constructor(schema: object, definitions: readonly Definition[]) {
    const all = Object.entries(schema).filter(([, t]) => t && typeof t === 'object' && read(t, 'Columns'))
    for (const [property, table] of all) this.tables.set(nameOf(table), { property, columns: columnsOf(table) })
    this.form = JSON.stringify([...this.tables].map(([name, { columns }]) => [name, columns.map(([, c]) => [c.name, c.getSQLType(), c.notNull, c.primary, c.isUnique, typeof c.default === 'object' ? null : c.default])]))
    for (const { manifest: { actor, tables } } of definitions) for (const t of tables) {
      const { columns } = this.tables.get(t.name) ?? fail(`"${actor}" syncs "${t.name}", which \`schema\` does not have`)
      const [theirs, ours] = [columns.map(([, c]) => c.name), [actor, ...t.columns.map((c) => c.name)]]
      const differ = [...theirs.filter((c) => !ours.includes(c)), ...ours.filter((c) => !theirs.includes(c))]
      if (differ.length > 0) fail(`"${t.name}" in \`schema\` does not fit the definition of "${actor}": ${differ.join(', ')}`)
    }
  }

  name(table: object): string {
    return nameOf(table)
  }
  /** One column's value, as SQLite holds it. */
  value(table: string, column: string, value: unknown): Value {
    return this.tables.get(table)!.columns.find(([, c]) => c.name === column)![1].mapToDriverValue(value) as Value
  }
  /** The same, of a row of the app's. */
  valueIn(table: string, column: string, row: object): Value {
    const [property] = this.tables.get(table)!.columns.find(([, c]) => c.name === column)!
    return this.value(table, column, (row as Record<string, unknown>)[property] ?? fail(`a key of "${table}" has its "${property}"`))
  }
  /** What was written to a row. A table the app no longer has is as SQLite had it. */
  row(name: string, key: Values, values: Values | null, beside: Values) {
    const table = this.tables.get(name)
    const of = (held: Values) => (table ? Object.fromEntries(table.columns.flatMap(([p, c]) => (c.name in held ? [[p, toApp(c, held[c.name]!)]] : []))) : held)
    return { table: table?.property ?? name, key: of(key), values: values && of({ ...beside, ...values }) }
  }
}

function toApp(column: Column, value: Value): unknown {
  if (value === null) return null
  if (column.getSQLType() !== 'blob') return column.mapFromDriverValue(value)
  const bytes = fromHex(value as string)
  // Drizzle makes a Buffer of them, which a browser does not have.
  return !('Buffer' in globalThis) ? bytes : column.mapFromDriverValue(bytes)
}
