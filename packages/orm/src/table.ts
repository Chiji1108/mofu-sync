import { isScalar } from '@mofu-sync/definition/merge'
import { ValidationError } from '@mofu-sync/definition/schema'
import { Increment, InputSchema, prepare } from './validation.ts'
export { Increment } from './validation.ts'
import { mapping, type Mapping } from '@mofu-sync/definition/mapping'
import { validLogical, storage, type Bundle, type ExtensionCodec, type ColumnIR, type TableIR } from '@mofu-sync/definition/schema'

export type SQLValue = string | number | Uint8Array | null
export const quote = (s: string) => '"' + s.replaceAll('"', '""') + '"'
function encode(c: ColumnIR, value: unknown, codec?: ExtensionCodec<unknown>): SQLValue {
  const bad = (): never => {
    if (c.kind === 'set') throw new TypeError('is a set. Provide a list of unique strings and numbers.')
    if (c.kind === 'map') throw new TypeError('is a map. Provide an object of scalar values.')
    throw new TypeError('Expected ' + c.kind + ' for "' + c.name + '"')
  }
  if (value === null) return c.nullable ? null : bad()
  if (c.logical && !validLogical(c.logical, value)) throw new TypeError('Invalid ' + c.logical.type + ' for "' + c.name + '"')
  if (codec) return codec.encode(value)
  switch (c.kind) {
    case 'boolean':
      return typeof value === 'boolean' ? Number(value) : bad()
    case 'integer':
    case 'counter':
      return typeof value === 'number' && Number.isSafeInteger(value) ? value : bad()
    case 'real':
      return typeof value === 'number' && Number.isFinite(value) ? value : bad()
    case 'text':
      return typeof value === 'string' ? value : bad()
    case 'bytes':
      return value instanceof Uint8Array ? value : bad()
    case 'set':
      return Array.isArray(value) && new Set(value).size === value.length &&
        [...value].every(x => typeof x === 'string' || (typeof x === 'number' && Number.isFinite(x)))
        ? JSON.stringify(value) : bad()
    case 'map':
      return typeof value === 'object' && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
        && Object.values(value).every(isScalar) ? JSON.stringify(value) : bad()
    case 'attachment': {
      if (typeof value !== 'object') return bad()
      const { id, size, type, name } = value as Partial<Attachment>
      return typeof id === 'string' && /^[0-9a-f]{32}$/.test(id) && Number.isSafeInteger(size) && size! > 0 &&
        typeof type === 'string' && (name === undefined || typeof name === 'string') ? JSON.stringify(value) : bad()
    }
  }
}
function decode(c: ColumnIR, value: unknown, codec?: ExtensionCodec<unknown>): unknown {
  if (value === null && c.nullable) return null
  if (codec && typeof value === 'string') return codec.decode(value)
  switch (c.kind) {
    case 'boolean':
      if (value === 0 || value === 1) return !!value
      break
    case 'map':
    case 'set':
    case 'attachment':
      if (typeof value === 'string') return JSON.parse(value)
      break
    case 'bytes':
      if (value instanceof ArrayBuffer) return new Uint8Array(value)
      return encode(c, value)
    default:
      return encode(c, value)
  }
  throw new TypeError('Unreadable ' + c.kind + ' value in "' + c.name + '"')
}

/** Known metadata reads stay precise. User SQL can read other tables or views. */
export type Reads = 'row' | 'metadata' | 'custom'
type Part = { table: string; sql: string; args: SQLValue[]; reads?: Reads }
export function dependencies<R>(tables: string[], selection: Select<R>, fields: Reads[] = []) {
  const sources = [...fields, selection.where?.part.reads, ...(selection.order ?? []).map((o) => o.reads)]
  if (sources.includes('custom')) return [...tables, 'mofu_versions']
  if (sources.includes('metadata')) return [...tables, 'mofu_rows']
  return tables
}
const same = (a: string, b: string) => {
  if (a !== b) throw new Error('Query of "' + a + '" uses a column from "' + b + '"')
}
export class Filter<R> {
  declare private readonly row: R
  readonly part: Part
  constructor(part: Part) {
    this.part = part
  }
  private combine(op: string, other: Filter<R>): Filter<R> {
    same(this.part.table, other.part.table)
    return new Filter({
      ...this.part,
      reads:
        this.part.reads === 'custom' || other.part.reads === 'custom'
          ? 'custom'
          : this.part.reads === 'metadata' || other.part.reads === 'metadata'
            ? 'metadata'
            : 'row',
      sql: '(' + this.part.sql + ' ' + op + ' ' + other.part.sql + ')',
      args: [...this.part.args, ...other.part.args],
    })
  }
  and(other: Filter<R>) {
    return this.combine('AND', other)
  }
  or(other: Filter<R>) {
    return this.combine('OR', other)
  }
  not(): Filter<R> {
    return new Filter({ ...this.part, sql: 'NOT (' + this.part.sql + ')' })
  }
  on(table: string) {
    same(table, this.part.table)
    return this.part
  }
}
export class Order<R> {
  declare private readonly row: R
  readonly table: string
  readonly sql: string
  readonly args: SQLValue[]
  readonly reads: Reads
  constructor(table: string, sql: string, args: SQLValue[] = [], reads: Reads = 'custom') {
    this.reads = reads
    this.table = table
    this.sql = sql
    this.args = args
  }
  nullsFirst() {
    return new Order<R>(this.table, this.sql + ' NULLS FIRST', this.args, this.reads)
  }
  nullsLast() {
    return new Order<R>(this.table, this.sql + ' NULLS LAST', this.args, this.reads)
  }
  on(table: string) {
    same(table, this.table)
    return this.sql
  }
}
export class Column<R, T> {
  readonly table: string
  readonly field: ColumnIR
  private readonly codec?: ExtensionCodec<T>
  constructor(table: string, field: ColumnIR, codec?: ExtensionCodec<T>) {
    this.table = table
    this.field = field
    this.codec = codec
  }
  bind(value: T): SQLValue {
    return encode(this.field, value, this.codec)
  }
  read(value: unknown): T {
    return decode(this.field, value, this.codec) as T
  }
  /** Build an extension predicate. Keep all data in the bound arguments. */
  predicate(sql: string, args: SQLValue[]): Filter<R> {
    return new Filter({ table: this.table, sql, args, reads: 'custom' })
  }
  private test(op: string, v: T): Filter<R> {
    return new Filter({
      table: this.table,
      sql: quote(this.field.name) + ' ' + op + ' ?',
      args: [encode(this.field, v, this.codec)],
    })
  }
  eq(value: T) {
    return this.test('IS', value)
  }
  ne(value: T) {
    return this.test('IS NOT', value)
  }
  gt(value: NonNullable<T>) {
    return this.test('>', value)
  }
  gte(value: NonNullable<T>) {
    return this.test('>=', value)
  }
  lt(value: NonNullable<T>) {
    return this.test('<', value)
  }
  lte(value: NonNullable<T>) {
    return this.test('<=', value)
  }
  like(value: Extract<T, string>) {
    return this.test('LIKE', value)
  }
  oneOf(values: readonly T[]): Filter<R> {
    return values
      .map((v) => this.eq(v))
      .reduce((result, f) => result.or(f), new Filter<R>({ table: this.table, sql: '0', args: [] }))
  }
  asc() {
    return new Order<R>(this.table, quote(this.field.name) + ' ASC', [], 'row')
  }
  desc() {
    return new Order<R>(this.table, quote(this.field.name) + ' DESC', [], 'row')
  }
}
export const add = (amount: number) => new Increment(amount)
export type Patch<R> = { [P in keyof R]?: R[P] | (number extends R[P] ? (R[P] extends number ? Increment : never) : never) }
export type Insert<R, D extends keyof R> = Omit<R, D> & Partial<Pick<R, D>>

/** A generated table also carries the codecs needed by partition keys and
 * the failed-change listener in the sync engine. */
export class Table<R extends object, D extends keyof R = never, N extends string = string, K extends keyof R = keyof R, A extends keyof R = never> {
  declare readonly $inferSelect: R
  declare readonly $key: K
  declare readonly $inferInsert: Insert<R, D>
  declare readonly _: { name: N; columns: R }
  declare private readonly defaults: D
  readonly [mapping]: Mapping
  readonly spec: TableIR
  readonly c: { readonly [P in keyof R]: Column<R, R[P]> }
  readonly name: N
  readonly insertSchema: InputSchema<Insert<R, D>>
  readonly updateSchema: InputSchema<Partial<Omit<R, K | A>>>
  private readonly codecs: Record<string, ExtensionCodec<unknown>>
  constructor(schema: Bundle | TableIR, name: N, codecs: Partial<{ [P in keyof R]: ExtensionCodec<NonNullable<R[P]>> }> = {}) {
    const spec = 'schema' in schema ? schema.schema.tables.find((t) => t.name === name) : schema
    if (!spec || spec.name !== name) throw new Error('Unknown table ' + name)
    this.codecs = codecs as Record<string, ExtensionCodec<unknown>>
    for (const c of spec.columns)
      if (c.extension && !Object.hasOwn(codecs, c.name))
        throw new Error('Missing ' + c.extension.id + ' codec for ' + name + '.' + c.name)
    this.spec = spec
    this.name = name
    const store = (field: ColumnIR, value: unknown) => encode(field, value, this.codec(field))
    this.insertSchema = new InputSchema(spec, false, store)
    this.updateSchema = new InputSchema({ name, columns: spec.columns.filter(c => !spec.key.includes(c.name) && c.name !== spec.sync?.actor) }, true, store)
    this.c = Object.fromEntries(spec.columns.map((c) => [c.name, new Column(name, c, this.codec(c))])) as typeof this.c
    this[mapping] = {
      name,
      columns: Object.fromEntries(
        spec.columns.map((c) => [
          c.name,
          {
            name: c.name,
            notNull: !c.nullable,
            primary: spec.key.includes(c.name),
            isUnique: false,
            default: c.default,
            local: c.local,
            getSQLType: () => storage(c),
            mapToDriverValue: (v: unknown) => encode(c, v, this.codec(c)),
            mapFromDriverValue: (v: unknown) => decode(c, v, this.codec(c)),
          },
        ]),
      ),
    }
  }
  codec(c: ColumnIR) {
    return c.extension ? this.codecs[c.name] : undefined
  }
  fields(input: object, mode: 'insert' | 'update' | 'key' = 'key') {
    const { fields, issues } = prepare(this.name, this.spec.columns, mode !== 'insert',
      (field, value) => encode(field, value, this.codec(field)), input, mode === 'update')
    if (issues.length) throw new ValidationError(issues)
    return fields.map(f => ({ ...f, column: quote(f.name) }))
  }
  read(row: Record<string, unknown>): R {
    return Object.fromEntries(this.spec.columns.map((c) => [c.name, decode(c, row[c.name], this.codec(c))])) as R
  }
}
export const defineTable = <R extends object, D extends keyof R, N extends string, K extends keyof R = keyof R, A extends keyof R = never>(
  schema: Bundle,
  name: N,
  codecs?: Partial<{ [P in keyof R]: ExtensionCodec<NonNullable<R[P]>> }>,
) => new Table<R, D, N, K, A>(schema, name, codecs)

/** Only columns stored by this actor appear in the server type. */
export const serverTable = <R extends object, D extends keyof R, N extends string, K extends keyof R = keyof R>(
  spec: TableIR & { name: N },
  codecs?: Partial<{ [P in keyof R]: ExtensionCodec<NonNullable<R[P]>> }>,
) => new Table<R, D, N, K>(spec, spec.name, codecs)

export type { Element, Scalar } from '@mofu-sync/definition/merge'
export type Attachment = import('@mofu-sync/definition').Reference<unknown>
export { mapping } from '@mofu-sync/definition/mapping'

export type AnyTable = Table<any, any, string>
export type Row<T extends AnyTable> = T['$inferSelect']
export type RowKey<T extends AnyTable> = Pick<Row<T>, T['$key'] & keyof Row<T>>
export type Fields<T extends AnyTable> = keyof Row<T> & string
export type Condition<R extends object> = Filter<R> | Partial<R> | import('./select.ts').Expression<boolean>

export function condition<R extends object, D extends keyof R>(table: Table<R, D>, input: Condition<R>): Filter<R> {
  if (input instanceof Filter) return input
  if ('on' in input && typeof input.on === 'function' && 'read' in input) {
    const { sql, args } = input.on(table.name)
    return new Filter<R>({ table: table.name, sql, args, reads: input.reads })
  }
  const predicates = Object.entries(input).map(([name, value]) => {
    if (!Object.hasOwn(table.c, name)) throw new Error('Unknown column ' + table.name + '.' + name)
    return table.c[name as keyof R].eq(value as R[keyof R])
  })
  if (!predicates.length) throw new Error('An empty filter matches every row. Provide at least one column.')
  return predicates.reduce((a, b) => a.and(b))
}

export type Select<R> = { where?: Filter<R>; order?: Order<R>[]; limit?: number; offset?: number }
export function count(value: number) {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError('Expected a non-negative integer')
  return value
}

export function clause<R>(name: string, options: Select<R>) {
  const { where, order, limit, offset } = options
  const filter = where?.on(name)
  return {
    sql:
      (filter ? ' WHERE ' + filter.sql : '') +
      (order?.length ? ' ORDER BY ' + order.map((o) => o.on(name)).join(', ') : '') +
      (limit !== undefined ? ' LIMIT ' + count(limit) + ' OFFSET ' + count(offset ?? 0) : ''),
    args: [...(filter?.args ?? []), ...(order?.flatMap((o) => o.args) ?? [])],
  }
}
export { copy, type Copy, type Bound } from './copy.ts'
export * from './logical.ts'
