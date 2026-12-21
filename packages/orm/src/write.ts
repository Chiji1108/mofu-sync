import { Filter, quote, type AnyTable, type Row, type RowKey, type SQLValue } from './table.ts'
import type { Session } from './index.ts'

type Name<N extends string> = AnyTable & { name: N }
type Actor<A extends string> = string extends A ? never : A
type Input<T extends AnyTable, A extends string> = Omit<T['$inferInsert'], Actor<A>> &
  Partial<Pick<T['$inferInsert'], Actor<A> & keyof T['$inferInsert']>>

// A single-column key also accepts its scalar value. Composite keys always
// use named fields, including when two columns have the same value type.
type Single<K, P = keyof K> = P extends keyof K ? keyof K extends P ? K[P] : never : never
type Lookup<K> = keyof K extends never ? never : K | Single<K>
export type PrimaryKey<T extends AnyTable, A extends string = never> = Lookup<Omit<RowKey<T>, Actor<A>>>

export function byPrimaryKey<T extends AnyTable>(table: T, value: unknown, actor?: string): Partial<Row<T>> | Filter<Row<T>> {
  const keys = table.spec.key.filter(key => key !== actor)
  const input = keys.length === 1 && (typeof value !== 'object' || value instanceof Uint8Array)
    ? { [keys[0]!]: value }
    : value
  if (!keys.length || !input || typeof input !== 'object' || Object.keys(input).length !== keys.length ||
      keys.some(key => !Object.hasOwn(input, key))) {
    throw new TypeError('Expected the complete primary key of ' + table.name + ' (' + keys.join(', ') + ')')
  }
  if (table.spec.sync) return new Filter<Row<T>>({
    table: table.name,
    sql: keys.map(key => quote(key) + ' COLLATE BINARY IS ?').join(' AND '),
    args: keys.map(key => table.c[key]!.bind((input as Record<string, unknown>)[key])),
  })
  return input as Partial<Row<T>>
}

type Mode = 'insert' | 'ignore' | 'upsert'
type Write = <T extends AnyTable>(table: T, values: readonly object[], mode: Mode) => Promise<Row<T>[]>
type Conflict = { onConflict?: 'ignore' }

/** Shared by the database, its transactions and scoped sessions. */
export abstract class Writer<N extends string = string, A extends string = never> {
  private readonly writeRows: Write
  protected constructor(write: Write) {
    this.writeRows = write
  }
  insert<T extends Name<N>>(table: T, values: NoInfer<Input<T, A>>): Promise<Row<T>>
  insert<T extends Name<N>>(table: T, values: NoInfer<Input<T, A>>, options: Conflict): Promise<Row<T> | undefined>
  async insert<T extends Name<N>>(table: T, values: NoInfer<Input<T, A>>, options?: Conflict) {
    return (await this.writeRows(table, [values], options?.onConflict ?? 'insert'))[0]
  }
  async upsert<T extends Name<N>>(table: T, values: NoInfer<Input<T, A>>): Promise<Row<T>> {
    return (await this.writeRows(table, [values], 'upsert'))[0]!
  }
  insertMany<T extends Name<N>>(table: T, values: readonly NoInfer<Input<T, A>>[], options?: Conflict) {
    return this.writeRows(table, values, options?.onConflict ?? 'insert')
  }
  upsertMany<T extends Name<N>>(table: T, values: readonly NoInfer<Input<T, A>>[]) {
    return this.writeRows(table, values, 'upsert')
  }
}

export function returning(table: AnyTable) {
  return table.spec.columns.map(c => quote(c.name)).join(',')
}

/** Keep the result order and per-input defaults deterministic, including
 * repeated keys. SQLite does not promise ordering for multi-row RETURNING. */
export async function write<T extends AnyTable>(
  tx: Session, table: T, values: readonly object[], mode: Mode, scope?: { kind: string; id: string },
): Promise<Row<T>[]> {
  const { key, sync } = table.spec
  const actor = sync?.actor
  const target = quote(table.name)
  const rowID = table.spec.columns.find(c => c.generated === 'rowid')?.name
  const columns = returning(table)
  const results: Row<T>[] = []
  for (const value of values) {
    let input = value
    if (scope) {
      const owner = (value as Record<string, unknown>)[scope.kind]
      if (owner != null && owner !== scope.id) throw new Error('Cannot insert into a different actor')
      input = { ...value, [scope.kind]: scope.id }
    }
    const fields = table.fields(input, 'insert')
    const args = fields.map(field => field.value)
    const names = fields.map(field => field.column).join(',')
    // A legacy UNIQUE ... ON CONFLICT REPLACE could delete a different
    // actor's row (and its local-only values) before trigger capture.
    const insert = mode === 'ignore' && !fields.length ? 'INSERT OR IGNORE INTO ' :
      actor ? 'INSERT OR ABORT INTO ' : 'INSERT INTO '
    let statement = insert + target +
      (fields.length ? ' (' + names + ') VALUES (' + fields.map(() => '?').join(',') + ')' : ' DEFAULT VALUES')
    const encoded = new Map(fields.map(f => [f.name, f.value]))
    if (mode === 'ignore' && fields.length) statement += ' ON CONFLICT DO NOTHING'
    // Without a generated rowid there is no existing row to target.
    const merge = mode === 'upsert' && (!rowID || encoded.has(rowID))
    if (merge) {
      if (!key.length || key.some(k => encoded.get(k) == null)) throw new Error('Upsert requires the complete primary key of ' + table.name)
      const mutable = fields.filter(f => f.name !== actor && !key.includes(f.name))
      statement += ' ON CONFLICT (' + key.map(quote).join(',') + ') DO '
      if (mutable.length) {
        const changed = mutable.map(({ column: c }) => c + ' COLLATE BINARY IS NOT excluded.' + c)
        const sameOwner = actor ? [...new Set([...key, actor])].map(quote)
          .map(c => c + ' COLLATE BINARY IS excluded.' + c + ' AND ').join('') : ''
        statement += 'UPDATE SET ' + mutable.map(({ column: c }) => c + '=excluded.' + c).join(',') +
          ' WHERE ' + sameOwner + '(' + changed.join(' OR ') + ')'
      } else statement += 'NOTHING'
    }
    let [row] = await tx.sql(statement + ' RETURNING ' + columns, args)
    if (!row && merge) {
      // No UPDATE on equal data, so no invalidation, local trigger or
      // outgoing operation. Look up the original under the same write lock.
      const match = actor && !key.includes(actor) ? [...key, actor] : key
      const lookup = match.map(k => quote(k) + (actor ? ' COLLATE BINARY' : '') + ' IS ?').join(' AND ')
      const args: SQLValue[] = match.map(k => encoded.get(k) ?? null)
      ;[row] = await tx.sql('SELECT ' + columns + ' FROM ' + target + ' WHERE ' + lookup, args)
      if (!row) throw new Error('The primary key belongs to a different actor or differs under BINARY comparison')
    }
    if (row) results.push(table.read(row))
    else if (mode !== 'ignore') throw new Error('No row returned from ' + table.name)
  }
  return results
}
