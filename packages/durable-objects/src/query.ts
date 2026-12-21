import { Projection, type Selected } from '@mofu-sync/orm/select'
import {
  Column,
  Filter,
  clause,
  condition,
  count,
  quote,
  type AnyTable,
  type Condition,
  type Order,
  type Select,
  type SQLValue,
  type Table,
} from '@mofu-sync/orm/table'

export type Visibility = { hiddenFrom?: string[]; visibleTo?: undefined } | { visibleTo: string[]; hiddenFrom?: undefined }
export type Entry<R> = { row: R; arrival: number; visibility: Visibility | undefined }

function audience(value: unknown): Visibility | undefined {
  if (value === null) return
  const { include, exclude } = JSON.parse(String(value)) as { include?: string[]; exclude?: string[] }
  return include ? { visibleTo: include } : { hiddenFrom: exclude ?? [] }
}

/** The insertion order assigned by this actor. Arrival numbers need not be consecutive. */
export function arrival<R extends object, D extends keyof R>(table: Table<R, D>): Column<R, number> {
  return new Column(table.name, { name: '_mofu_arrival', kind: 'integer', local: false, nullable: false })
}

/** Restrict a query to the rows the actor would send this member.
 * Membership itself is checked separately by the connect rule. */
export function isVisibleTo<R extends object, D extends keyof R>(table: Table<R, D>, identity: string): Filter<R> {
  const sql = `case when _mofu_visibility is null then 1
    when json_type(_mofu_visibility,'$.include') is not null then exists(select 1 from json_each(_mofu_visibility,'$.include') where value=?)
    else not exists(select 1 from json_each(_mofu_visibility,'$.exclude') where value=?) end`
  return new Filter({ table: table.name, sql, args: [identity, identity] })
}

export function isVisibleToEveryone<R extends object, D extends keyof R>(table: Table<R, D>): Filter<R> {
  return new Filter({ table: table.name, sql: '_mofu_visibility is null', args: [] })
}

type Sql = DurableObjectStorage['sql']
const bind = (v: SQLValue) => (v instanceof Uint8Array ? v.slice().buffer : v)
/** A synchronous query in the same SQLite transaction as the actor. */
export class Query<R extends object, D extends keyof R> {
  private readonly table: Table<R, D>
  private readonly sql: Sql
  private readonly options: Select<R>
  constructor(sql: Sql, table: Table<R, D>, options: Select<R> = {}) {
    this.table = table
    this.sql = sql
    this.options = options
  }
  select<const F extends Selected<R>>(fields: F) {
    return new Selection(this.sql, this.table.name, new Projection<R, F>(this.table.name, fields, this.options))
  }
  where(input: Condition<R>) {
    const filter = condition(this.table, input)
    return new Query(this.sql, this.table, { ...this.options, where: this.options.where?.and(filter) ?? filter })
  }
  orderBy(...orders: Order<R>[]) {
    return new Query(this.sql, this.table, { ...this.options, order: orders })
  }
  limit(n: number, offset = 0) {
    return new Query(this.sql, this.table, { ...this.options, limit: count(n), offset: count(offset) })
  }
  private rows(fields: string, aggregate = false) {
    const { sql, args } = clause(this.table.name, this.options)
    const statement = 'SELECT ' + fields + ' FROM ' + quote(this.table.name) + sql
    return this.sql.exec(aggregate ? 'SELECT count(*) AS n FROM (' + statement + ')' : statement, ...args.map(bind))
  }
  private fields() {
    return this.table.spec.columns.map((c) => quote(c.name)).join(',')
  }
  all(): R[] {
    return this.rows(this.fields())
      .toArray()
      .map((r) => this.table.read(r))
  }
  first(): R | undefined {
    return this.limit(Math.min(1, this.options.limit ?? 1), this.options.offset).all()[0]
  }
  count() {
    return Number(this.rows('1', true).one().n)
  }
  entries(): Entry<R>[] {
    return this.rows(this.fields() + ', _mofu_arrival, _mofu_visibility')
      .toArray()
      .map((r) => ({
        row: this.table.read(r),
        arrival: Number(r._mofu_arrival),
        visibility: audience(r._mofu_visibility),
      }))
  }
}

/** Only actor-tracked writes can change replicated data. Application-owned
 * tables may still be read and written with ctx.storage.sql. */
export class Db {
  private readonly sql: Sql
  private readonly tables: Set<AnyTable>
  constructor(sql: Sql, tables: AnyTable[]) {
    this.sql = sql
    this.tables = new Set(tables)
  }
  from<R extends object, D extends keyof R>(table: Table<R, D>) {
    if (!this.tables.has(table)) throw new Error('Unknown actor table ' + table.name)
    return new Query(this.sql, table)
  }
}

export class Selection<R, F extends Selected<R>> {
  private readonly db: Sql
  private readonly table: string
  private readonly query: Projection<R, F>
  constructor(db: Sql, table: string, query: Projection<R, F>) {
    this.db = db
    this.table = table
    this.query = query
  }
  groupBy(...by: Column<R, any>[]) {
    return new Selection(this.db, this.table, this.query.grouped(by))
  }
  perGroup(n: number, ...by: Column<R, any>[]) {
    return new Selection(this.db, this.table, this.query.grouped(by, n))
  }
  all() {
    const { sql, args } = this.query.statement()
    return this.query.read(this.db.exec(sql, ...args.map(bind)).toArray())
  }
  first() {
    return this.all()[0]
  }
}
