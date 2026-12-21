import type { AnyTable, Fields, Row } from './table.ts'
import { extensionFormat, storage } from '@mofu-sync/definition/schema'

type TextField<T extends AnyTable> = {
  [K in Fields<T>]: Row<T>[K] extends string | null ? K : never
}[Fields<T>]
type Source<F extends AnyTable, Value> = {
  [K in Fields<F>]: Row<F>[K] extends Value ? K : never
}[Fields<F>]

export type Copy = {
  readonly name: string
  readonly from: AnyTable
  readonly into: AnyTable
  readonly actor: string
  readonly source: string
  readonly columns: readonly (readonly [to: string, from: string])[]
  with(actors: Actors): Bound
}
export type Actors = { getByName(name: string): unknown }
export type Bound = { copy: Copy; actors: Actors }

/** Map a source actor's visible rows to a server-owned table on each
 * recipient. Name every copied field explicitly, including key fields. */
export function copy<F extends AnyTable, T extends AnyTable>(
  name: string,
  of: {
    from: F
    into: T
    actor: TextField<NoInfer<F>>
    source: TextField<NoInfer<T>>
    columns: { [K in Fields<NoInfer<T>>]?: Source<NoInfer<F>, Row<T>[K]> }
  },
): Copy {
  const { from, into, actor, source } = of
  const fail = (message: string): never => {
    throw new Error('Copy "' + name + '": ' + message)
  }
  if (!name || name.includes('\0')) fail('give the copy a name')
  const field = (table: AnyTable, key: string) =>
    table.spec.columns.find((c) => c.name === key) ?? fail('no such column ' + table.name + '.' + key)
  if (field(from, actor).kind !== 'text' || field(into, source).kind !== 'text') fail('actor and source must be text columns')
  const columns = Object.entries(of.columns as Record<string, string>).map(([to, key]) => {
    if (to === source) fail('source is filled by Mofu')
    const a = field(from, key),
      b = field(into, to)
    if (!b.nullable && a.nullable) fail(key + ' may be null')
    if (
      storage(a) !== storage(b) ||
      a.kind !== b.kind ||
      a.payload !== b.payload ||
      (a.extension && extensionFormat(a.extension)) !== (b.extension && extensionFormat(b.extension))
    )
      fail('incompatible columns ' + key + ' and ' + to)
    return [to, key] as const
  })
  const mapped = new Map(columns)
  for (const c of into.spec.columns)
    if (c.name !== source && !c.nullable && c.default === undefined && !mapped.has(c.name))
      fail('missing required column ' + c.name)
  const key = into.spec.key
  const their = from.spec.key.filter((c) => c !== actor)
  const held = key.filter((k) => k !== source).map((k) => mapped.get(k))
  if (!key.includes(source) || held.length !== their.length || !their.every((c) => held.includes(c)))
    fail('the key of "' + into.name + '" must be source plus the key of "' + from.name + '" without actor')
  const result: Copy = { name, from, into, actor, source, columns, with: (actors) => ({ copy: result, actors }) }
  return result
}
