import type { Definition } from '@mofu-sync/definition'
import type { Value, Values } from '@mofu-sync/server'
import { fromHex } from './table.ts'

import { mapping, type Mapping, type Column } from '@mofu-sync/definition/mapping'
export { mapping, type Mapping } from '@mofu-sync/definition/mapping'
const metadata = (table: object) => (table as { [mapping]?: Mapping })[mapping]
const nameOf = (table: object) => metadata(table)?.name ?? fail('Expected a generated Mofu table')
const columnsOf = (table: object) => Object.entries(metadata(table)!.columns)
const fail = (what: string): never => {
  throw new Error(what)
}

/** The app's tables that are synced, between what the app has of a row, in the generated model, and what SQLite holds. */
export class Tables {
  private tables = new Map<string, { property: string; columns: [property: string, column: Column][] }>()
  /** How every table of the app's is, as text: another, where a migration changes one. */
  readonly form: string

  constructor(schema: object, definitions: readonly Definition[]) {
    const all = Object.entries(schema).filter(([, t]) => t && typeof t === 'object' && metadata(t))
    for (const [property, table] of all) this.tables.set(nameOf(table), { property, columns: columnsOf(table) })
    this.form = JSON.stringify(
      [...this.tables].map(([name, { columns }]) => [
        name,
        columns.map(([, c]) => [
          c.name,
          c.getSQLType(),
          c.notNull,
          c.primary,
          c.isUnique,
          typeof c.default === 'object' ? null : c.default,
        ]),
      ]),
    )
    for (const {
      manifest: { actor, tables },
    } of definitions)
      for (const t of tables) {
        const { columns } = this.tables.get(t.name) ?? fail(`"${actor}" syncs "${t.name}", which \`schema\` does not have`)
        const [theirs, ours] = [
          columns.filter(([, c]) => !c.local).map(([, c]) => c.name),
          [actor, ...t.columns.map((c) => c.name)],
        ]
        const differ = [...theirs.filter((c) => !ours.includes(c)), ...ours.filter((c) => !theirs.includes(c))]
        if (differ.length > 0) fail(`"${t.name}" in \`schema\` does not fit the definition of "${actor}": ${differ.join(', ')}`)
      }
  }

  name(table: object): string {
    return nameOf(table)
  }
  /** One column's value, as SQLite holds it. */
  value(table: string, column: string, value: unknown): Value {
    return this.tables
      .get(table)!
      .columns.find(([, c]) => c.name === column)![1]
      .mapToDriverValue(value) as Value
  }
  /** The same, of a row of the app's. */
  valueIn(table: string, column: string, row: object): Value {
    const [property] = this.tables.get(table)!.columns.find(([, c]) => c.name === column)!
    return this.value(
      table,
      column,
      (row as Record<string, unknown>)[property] ?? fail(`a key of "${table}" has its "${property}"`),
    )
  }
  /** What was written to a row. A table the app no longer has is as SQLite had it. */
  row(name: string, key: Values, values: Values | null, beside: Values) {
    const table = this.tables.get(name)
    const of = (held: Values) =>
      table ? Object.fromEntries(table.columns.flatMap(([p, c]) => (c.name in held ? [[p, toApp(c, held[c.name]!)]] : []))) : held
    return { table: table?.property ?? name, key: of(key), values: values && of({ ...beside, ...values }) }
  }
}

function toApp(column: Column, value: Value): unknown {
  if (value === null) return null
  if (column.getSQLType() !== 'blob') return column.mapFromDriverValue(value)
  const bytes = fromHex(value as string)
  return column.mapFromDriverValue(bytes)
}
