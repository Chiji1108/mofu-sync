import { Filter, Order, quote, type Table } from './table.ts'
import { Expression } from './select.ts'

/** Reuse the outbox's SQLite-quoted composite key, including the actor
 * prefix once even for a table that includes the actor in its primary key. */
function record(table: Table<any, any>, name: string) {
  const actor = table.spec.sync?.actor
  if (!actor || name !== table.name) throw new Error('Expected the generated synced table ' + table.name)
  const own = (field: string) => quote(name) + '.' + quote(field)
  const key = table.spec.key
    .filter((c) => c !== actor)
    .map((c) => 'quote(' + own(c) + ')')
    .join(" || ',' || ")
  return {
    sql: 'mofu_rows.actor = ? || ' + own(actor) + ' AND mofu_rows."table" = ? AND mofu_rows."key" = ' + key,
    args: [actor + '/', name],
  }
}

class Arrival<R> extends Expression<number | null> {
  private readonly name: string
  constructor(table: Table<any, any>) {
    super(
      (name) => {
        const { sql, args } = record(table, name)
        return { sql: '(SELECT arrival FROM mofu_rows WHERE ' + sql + ')', args }
      },
      undefined,
      'metadata',
    )
    this.name = table.name
  }
  private compare(op: string, value: number | null) {
    const { sql, args } = this.on(this.name)
    return new Filter<R>({ table: this.name, sql: sql + ' ' + op + ' ?', reads: 'metadata', args: [...args, value] })
  }
  eq(v: number | null) {
    return this.compare('IS', v)
  }
  gt(v: number) {
    return this.compare('>', v)
  }
  lt(v: number) {
    return this.compare('<', v)
  }
  private order(direction: string) {
    const { sql, args } = this.on(this.name)
    return new Order<R>(this.name, sql + ' ' + direction, args, 'metadata')
  }
  asc() {
    return this.order('ASC')
  }
  desc() {
    return this.order('DESC')
  }
}

/** Server insertion order, or null before confirmation. */
export function arrival<R extends object, D extends keyof R>(table: Table<R, D>) {
  return new Arrival<R>(table)
}

/** True until the actor has answered the latest local edit. */
export function isPending<R extends object, D extends keyof R>(table: Table<R, D>) {
  return new Expression<boolean>(
    (name) => {
      const { sql, args } = record(table, name)
      return { sql: 'EXISTS(SELECT 1 FROM mofu_rows WHERE ' + sql + ' AND pending IS NOT NULL)', args }
    },
    Boolean,
    'metadata',
  )
}
