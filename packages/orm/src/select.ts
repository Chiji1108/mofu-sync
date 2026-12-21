import { Column, Filter, Order, dependencies, type Reads, clause, count, quote, type SQLValue, type Select } from './table.ts'

type Part = Column<any, any> | Filter<any> | Expression<any, any> | SQLValue | boolean
type Sql = { sql: string; args: SQLValue[] }
const field = (table: string, column: Column<any, any>) => {
  if (column.table !== table) throw new Error('Expected a column of ' + table + ', got ' + column.table + '.' + column.field.name)
  return quote(table) + '.' + quote(column.field.name)
}

/** A scalar SQLite expression. Interpolated data is bound, including text. */
export class Expression<T, R = unknown> {
  declare private readonly source: (row: R) => void
  private readonly compile: (table: string) => Sql
  readonly read: (value: unknown) => T
  readonly reads: Reads
  constructor(compile: (table: string) => Sql, read: (value: unknown) => T = (value) => value as T, reads: Reads = 'custom') {
    this.reads = reads
    this.compile = compile
    this.read = read
  }
  on(table: string) {
    return this.compile(table)
  }
  map<U>(read: (value: T) => U) {
    return new Expression<U, R>(this.compile, (v) => read(this.read(v)), this.reads)
  }
}

export function sql<T = unknown>(parts: TemplateStringsArray, ...values: Part[]): Expression<T> {
  return new Expression((table) => {
    const args: SQLValue[] = []
    let sql = parts[0]!
    for (const [i, v] of values.entries()) {
      if (v instanceof Column) sql += field(table, v)
      else if (v instanceof Filter || v instanceof Expression) {
        const nested = v.on(table)
        sql += '(' + nested.sql + ')'
        args.push(...nested.args)
      } else {
        sql += '?'
        args.push(typeof v === 'boolean' ? Number(v) : v)
      }
      sql += parts[i + 1]!
    }
    return { sql, args }
  })
}
// A regular column next to an aggregate must also be a grouping key.
// Restrict that check to known expressions. Arbitrary SQL stays explicit.
class Aggregate<T, R> extends Expression<T, R> {
  readonly codec: object
  constructor(compile: (table: string) => Sql, read: (value: unknown) => T, reads: Reads, codec: object) {
    super(compile, read, reads)
    this.codec = codec
  }
}

function numeric(value: unknown): number | null {
  if (value === null) return null
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError('Expected a numeric aggregate')
  return value
}
function integer(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new RangeError('Integer aggregate exceeds the safe range')
  return value
}

const aggregate = <R, T>(fn: string, column: Column<R, any>, read: (value: unknown) => T, codec: object) =>
  new Aggregate<T, R>(table => ({ sql: fn + '(' + field(table, column) + ')', args: [] }), read, 'row', codec)

export function sum<R, T extends number | null>(column: Column<R, T>) {
  const read = column.field.kind === 'real' ? numeric : (v: unknown) => v === null ? null : integer(v)
  return aggregate('sum', column, read, column)
}
export function avg<R, T extends number | null>(column: Column<R, T>) {
  return aggregate('avg', column, numeric, numeric)
}
export function min<R, T>(column: Column<R, T>) {
  return aggregate('min', column, v => v === null ? null : column.read(v), column)
}
export function max<R, T>(column: Column<R, T>) {
  return aggregate('max', column, v => v === null ? null : column.read(v), column)
}
export function countValues<R, T>(column: Column<R, T>) {
  return aggregate('count', column, integer, integer)
}
export function countDistinct<R, T>(column: Column<R, T>) {
  return new Aggregate<number, R>(
    table => ({ sql: 'count(distinct ' + field(table, column) + ')', args: [] }), integer, 'row', integer,
  )
}
export const countRows = <R = unknown>(where?: Filter<R>) =>
  new Aggregate<number, R>(
    (table) => {
      if (!where) return { sql: 'count(*)', args: [] }
      const { sql, args } = where.on(table)
      return { sql: 'count(*) filter (where ' + sql + ')', args }
    },
    integer,
    where?.part.reads ?? 'row',
    integer,
  )
export type Selected<R> = Record<string, Column<R, any> | Expression<any, R>>
export type Result<F> = { [K in keyof F]: F[K] extends Column<any, infer V> | Expression<infer V, any> ? V : never }

// A projection created on every render must be stable while its SQLite
// result is unchanged. A user-provided map can close over changing state,
// so only assign reusable identities to known column and aggregate codecs.
const codecs = new WeakMap<object, number>()
let nextCodec = 0
function identity(codec: object) {
  let id = codecs.get(codec)
  if (id === undefined) codecs.set(codec, (id = ++nextCodec))
  return id
}

export class Projection<R, F extends Selected<R>> {
  private readonly table: string
  private readonly fields: F
  private readonly options: Select<R>
  private readonly group: Column<R, any>[]
  private readonly n?: number
  constructor(table: string, fields: F, options: Select<R>, group: Column<R, any>[] = [], n?: number) {
    this.table = table
    this.fields = fields
    this.options = options
    this.group = group
    this.n = n
  }
  grouped(by: Column<R, any>[], n?: number) {
    if (!by.length) throw new Error('Group by at least one column')
    if (n !== undefined && this.options.order?.some(order => /^\d+ /.test(order.sql)))
      throw new Error('Order by source columns before perGroup')
    if (n !== undefined && (!count(n) || !this.options.order?.length))
      throw new Error('Use a positive limit and orderBy before perGroup')
    return new Projection(this.table, this.fields, this.options, by, n)
  }
  ordered(key: keyof F & string, direction: 'asc' | 'desc') {
    const index = Object.keys(this.fields).indexOf(key)
    if (index < 0) throw new Error('Expected a selected field')
    if (this.n !== undefined) throw new Error('Order before perGroup')
    const value = this.fields[key]
    const column = value instanceof Column ? field(this.table, value) : String(index + 1)
    const order = [new Order<R>(this.table, column + (direction === 'asc' ? ' ASC' : ' DESC'), [], 'row')]
    return new Projection<R, F>(this.table, this.fields, { ...this.options, order }, this.group)
  }
  limited(limit: number, offset: number) {
    if (this.n !== undefined) throw new Error('perGroup cannot be combined with a global limit')
    return new Projection<R, F>(this.table, this.fields, { ...this.options, limit: count(limit), offset: count(offset) }, this.group)
  }
  decoder(first: boolean) {
    const layout: [string, number][] = []
    for (const [name, field] of Object.entries(this.fields)) {
      if (field instanceof Column) layout.push([name, identity(field)])
      else if (field instanceof Aggregate) layout.push([name, identity(field.codec)])
      else return first ? undefined : this
    }
    return JSON.stringify([first, layout])
  }
  get tables() {
    return dependencies(
      [this.table],
      this.options,
      Object.values(this.fields).map((v) => (v instanceof Expression ? v.reads : 'row')),
    )
  }
  statement() {
    const args: SQLValue[] = []
    const names = Object.keys(this.fields)
    if (!names.length) throw new Error('Select at least one column')
    const aggregated = Object.values(this.fields).some(value => value instanceof Aggregate)
    if (aggregated && this.n !== undefined) throw new Error('Use groupBy for aggregate expressions')
    if (this.n === undefined && (aggregated || this.group.length)) {
      for (const value of Object.values(this.fields)) {
        if (value instanceof Column && !this.group.some(c => c.table === value.table && c.field.name === value.field.name))
          throw new Error('Include ' + value.field.name + ' in groupBy or aggregate it')
      }
    }
    const fields = names.map((name, i) => {
      const v = this.fields[name]!
      const as = ' AS _m' + i
      if (v instanceof Column) return field(this.table, v) + as
      const part = v.on(this.table)
      args.push(...part.args)
      return part.sql + as
    })
    const { where, order, limit, offset } = this.options
    const filter = clause(this.table, { where })
    const suffix = clause(this.table, { order, limit, offset })
    const group = this.group.map((c) => field(this.table, c)).join(',')
    const from = ' FROM ' + quote(this.table) + filter.sql
    if (this.n !== undefined) {
      if (limit !== undefined) throw new Error('perGroup cannot follow a global limit')
      const rank = 'row_number() OVER (PARTITION BY ' + group + suffix.sql + ') AS _rank'
      return {
        sql: 'SELECT * FROM (SELECT ' + [...fields, rank].join(',') + from + ') WHERE _rank <= ?',
        args: [...args, ...suffix.args, ...filter.args, this.n],
      }
    }
    return {
      sql: 'SELECT ' + fields.join(',') + from + (group ? ' GROUP BY ' + group : '') + suffix.sql,
      args: [...args, ...filter.args, ...suffix.args],
    }
  }
  one() {
    const { sql, args } = this.statement()
    return { sql: 'SELECT * FROM (' + sql + ') LIMIT 1', args }
  }
  read(rows: Record<string, unknown>[]): Result<F>[] {
    const fields = Object.entries(this.fields)
    return rows.map((row) => Object.fromEntries(fields.map(([key, value], i) => [key, value.read(row['_m' + i])])) as Result<F>)
  }
}
