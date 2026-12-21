import { explain } from './profile.ts'
import type { Definition } from '@mofu-sync/client'
import { first, querySession, rows } from './observe.ts'
import type { Session } from './index.ts'
import type { ScopedSession } from './scope.ts'
import type { Reader } from './request.ts'
import { Column, type SQLValue } from './table.ts'

// Generated code uses the same column codecs as the query builder. An
// expression without an origin column gets one of SQLite's scalar codecs.
const primitive = <T>(kind: 'text' | 'integer' | 'real' | 'boolean' | 'bytes') =>
  new Column<unknown, T>('SQL', { name: 'value', kind, nullable: false, local: true })
export const text = primitive<string>('text')
export const integer = primitive<number>('integer')
export const real = primitive<number>('real')
export const boolean = primitive<boolean>('boolean')
export const bytes = primitive<Uint8Array>('bytes')

export function bind<T>(column: Column<any, T>, value: T | null, nullable: boolean): SQLValue {
  if (value === null) {
    if (!nullable) throw new TypeError('Expected a non-null SQL parameter')
    return null
  }
  const encoded = column.bind(value)
  return encoded instanceof Uint8Array ? new Uint8Array(encoded) : encoded
}

/** Named IN lists bind one JSON array of encoded SQLite scalars. */
export function bindList<T>(column: Column<any, T>, values: readonly NonNullable<T>[]): string {
  if (!Array.isArray(values)) throw new TypeError('Expected an array for an IN parameter')
  return JSON.stringify(Array.from(values, value => {
    const item = bind(column, value, false)
    if (typeof item === 'string' && !item.includes('\0') && item.isWellFormed()) return item
    if (typeof item === 'number' && Number.isFinite(item)) return item
    throw new TypeError('Expected a number or Unicode text without NUL in an IN list')
  }))
}

export function decode<T>(column: Column<any, T>, value: unknown, nullable: false): NonNullable<T>
export function decode<T>(column: Column<any, T>, value: unknown, nullable: true): NonNullable<T> | null
export function decode<T>(column: Column<any, T>, value: unknown, nullable: boolean) {
  if (value === null) {
    if (!nullable) throw new TypeError('Unexpected NULL in SQL result. Check @result nullability.')
    return null
  }
  return column.read(value)
}

type Statement<P> = {
  sql: string
  bind: (input: P) => SQLValue[]
}
type Row = Record<string, unknown>
type Read<P, T> = Statement<P> & {
  row: (row: Row) => T
  tables: string[]
}
// Reuse the ordinary query path. Inline calls in React share the same
// observer and result while active, including the actor id in the key.
function selection<P, T>(db: Session, plan: Read<P, T>, args: SQLValue[]) {
  const select = () => db.query(plan.tables, plan.sql, args)
  const observe = () => db.observeRows(plan.tables, { sql: plan.sql, args })
  return {
    explain: () => explain(db, plan.tables, { sql: plan.sql, args }),
    all: async () => (await select()).map(plan.row),
    first: async () => {
      const [row] = await select()
      return row && plan.row(row)
    },
    watch: () => rows(observe(), { read: plan.row }, plan.row),
    watchFirst: () => first(observe(), { read: plan.row }, plan),
  }
}

/** A database-level query is explicitly separate from an actor request.
 * The latter always gets its bindings from the reader, even when composed. */
export function query<P, T>(plan: Read<P, T>) {
  return Object.assign((db: Session, input: P) => selection(db, plan, plan.bind(input)), {
    async read(reader: Reader, input: P) {
      if (reader.actorID !== undefined) throw new Error('Use this SQL query on the whole database')
      return (await reader.metadata(plan.tables, plan.sql, plan.bind(input))).map(plan.row)
    },
  })
}

export function scoped<D extends Definition, P, T>(definition: D, owners: number, plan: Read<P, T>) {
  const args = (kind: string | undefined, id: string | undefined, input: P) => {
    if (kind !== definition.manifest.actor || id === undefined)
      throw new Error('Use the ' + definition.manifest.actor + ' scope for this query')
    return [...Array<SQLValue>(owners).fill(id), ...plan.bind(input)]
  }
  return Object.assign((scope: ScopedSession<D>, input: P) =>
    selection(scope[querySession], plan, args(scope.kind, scope.id, input)), {
    async read(reader: Reader<D>, input: P) {
      return (await reader.metadata(plan.tables, plan.sql, args(reader.actorKind, reader.actorID, input))).map(plan.row)
    },
  })
}

type Mutation<P, T> = Statement<P> & { result: (rows: Row[]) => T }

/** Decode RETURNING before the surrounding write transaction can commit. */
function execute<P, T>(session: Session, plan: Mutation<P, T>, args: SQLValue[]) {
  return session.writing(async tx => plan.result(await tx.sql(plan.sql, args)))
}

export function mutation<P, T>(plan: Mutation<P, T>) {
  return async (session: Session, input: P) => execute(session, plan, plan.bind(input))
}

export function scopedMutation<D extends Definition, P, T>(definition: D, index: number, plan: Mutation<P, T>) {
  return async (scope: ScopedSession<D>, input: P) => {
    if (scope.kind !== definition.manifest.actor || scope.id === undefined)
      throw new Error('Use the ' + definition.manifest.actor + ' scope for this mutation')
    const args = plan.bind(input)
    args.splice(index, 0, scope.id)
    return execute(scope[querySession], plan, args)
  }
}
