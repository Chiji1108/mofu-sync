import { Column, Filter, dependencies, type Reads, clause, count, quote, type SQLValue, type Select } from './table.ts'

type Part = Column<any, any> | Filter<any> | Expression<any> | SQLValue | boolean
type Sql = { sql: string; args: SQLValue[] }
const field = (table: string, column: Column<any, any>) => {
  if (column.table !== table) throw new Error('Expected a column of ' + table + ', got ' + column.table + '.' + column.field.name)
  return quote(table) + '.' + quote(column.field.name)
}

/** A scalar SQLite expression. Interpolated data is bound, including text. */
export class Expression<T> {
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
    return new Expression<U>(this.compile, (v) => read(this.read(v)), this.reads)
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
export const countRows = (where?: Filter<any>) =>
  new Expression<number>(
    (table) => {
      if (!where) return { sql: 'count(*)', args: [] }
      const { sql, args } = where.on(table)
      return { sql: 'count(*) filter (where ' + sql + ')', args }
    },
    Number,
    where?.part.reads ?? 'row',
  )
export type Selected<R> = Record<string, Column<R, any> | Expression<any>>
export type Result<F> = { [K in keyof F]: F[K] extends Column<any, infer V> | Expression<infer V> ? V : never }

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
    if (n !== undefined && (!count(n) || !this.options.order?.length))
      throw new Error('Use a positive limit and orderBy before perGroup')
    return new Projection(this.table, this.fields, this.options, by, n)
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
