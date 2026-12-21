import type { Definition, HeldRange } from '@mofu-sync/client'
import type { Reader } from './request.ts'
import { arrival } from './status.ts'
import { Filter, quote, type AnyTable, type Condition, type Order, type Row } from './table.ts'

type Spec<D extends Definition, T extends AnyTable> = Extract<D['manifest']['tables'][number], { readonly name: T['name'] }>
export type PageOptions<D extends Definition, T extends AnyTable> = {
  size: number
  where?: Condition<Row<T>>
  orderBy?: Order<Row<T>>[]
} & (Spec<D, T> extends { readonly partitionBy: infer K extends keyof Row<T> }
  ? { partition: Row<T>[K] }
  : Spec<D, T> extends { readonly paged: true }
    ? { partition?: never }
    : never)

/** Read one more row than requested and the partition's held ranges in the
 * same snapshot. Coverage is as of the last exchange, independent of the
 * page size and of any additional local predicate. */
export type Page<R> = {
  rows: R[]
  hasMoreLocal: boolean
  ranges: HeldRange[]
  coverage: 'notLoaded' | 'partial' | 'complete'
}

export async function page<D extends Definition, T extends AnyTable>(
  db: Reader<D>,
  table: T,
  options: PageOptions<D, T>,
): Promise<Page<Row<T>>> {
  const spec = table.spec.sync
  const size = options.size
  if (!Number.isSafeInteger(size + 1) || size <= 0) throw new RangeError('Choose a positive page size')
  if (!spec || (!spec.paged && !spec.partitionBy) || !!spec.partitionBy !== (options.partition != null))
    throw new Error('Check the partition key for ' + table.name)
  const key = spec.partitionBy
  let query = db.from(table)
  if (key) {
    // The partition id must agree with the exact key in mofu_partitions,
    // even for a legacy column declared with a non-binary collation.
    query = query.where(new Filter<Row<T>>({
      table: table.name,
      sql: quote(key) + ' COLLATE BINARY IS ?',
      args: [table.c[key]!.bind(options.partition)],
    }))
  }
  if (options.where) query = query.where(options.where)
  const order = options.orderBy?.length ? options.orderBy : [arrival(table).desc().nullsFirst()]
  const keys = table.spec.key.map((k) => table.c[k]!.asc())
  const rows = await query
    .orderBy(...order, ...keys)
    .limit(size + 1)
    .all()
  const [held] = await db.metadata(
    ['mofu_partitions'],
    'SELECT ranges FROM mofu_partitions WHERE actor=? AND "table"=? AND "partition"=?',
    [spec.actor + '/' + db.actorID, table.name, JSON.stringify(options.partition ?? null)],
  )
  const ranges: HeldRange[] = (JSON.parse(String(held?.ranges ?? '[]')) as [number, number | null][]).map(([after, through]) => ({
    after,
    through,
    hasOlder: after > 0,
    hasNewer: through !== null,
  }))
  const coverage = !ranges.length
    ? 'notLoaded'
    : ranges.length === 1 && !ranges[0]!.hasOlder && !ranges[0]!.hasNewer
      ? 'complete'
      : 'partial'
  return { rows: rows.slice(0, size), hasMoreLocal: rows.length > size, ranges, coverage }
}
