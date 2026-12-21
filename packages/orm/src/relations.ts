import { first, rows } from './observe.ts'
import { clause, dependencies, type Select, type Table } from './table.ts'
import type { Session } from './index.ts'

/** An unavailable target might be on a different page, inaccessible or
 * deleted. Do not erase the local reference on the basis of a failed lookup. */
export type Related<T, ID> = { state: 'none' } | { state: 'unavailable'; id: ID } | { state: 'loaded'; value: T }
export type Joined<R, T, ID> = { row: R; related: Related<T, ID> }

/** Created by the schema generator. The SQL contains only quoted schema
 * names. Runtime filters, including the actor, use bound parameters. */
export class Reference<R extends object, T extends object, ID> {
  readonly source: Table<R, any>
  readonly target: Table<T, any>
  readonly sql: string
  private readonly column: keyof R
  private readonly key: number
  private readonly prefix: string
  constructor(source: Table<R, any>, target: Table<T, any>, column: keyof R, key: number, prefix: string, sql: string) {
    this.source = source
    this.target = target
    this.column = column
    this.key = key
    this.prefix = prefix
    this.sql = sql
  }
  read(value: Record<string, unknown>): Joined<R, T, ID> {
    const row = this.source.read(value)
    const id = row[this.column]
    if (id === null) return { row, related: { state: 'none' } }
    if (value[this.prefix + this.key] === null) return { row, related: { state: 'unavailable', id: id as ID } }
    const record = Object.fromEntries(this.target.spec.columns.map((c, i) => [c.name, value[this.prefix + i]]))
    return { row, related: { state: 'loaded', value: this.target.read(record) } }
  }
}

export class JoinedQuery<R extends object, T extends object, ID> {
  private readonly db: Session
  private readonly ref: Reference<R, T, ID>
  private readonly options: Select<R>
  constructor(db: Session, ref: Reference<R, T, ID>, options: Select<R>) {
    this.db = db
    this.ref = ref
    this.options = options
  }
  private statement() {
    const { sql, args } = clause(this.ref.source.name, this.options)
    return { sql: this.ref.sql + sql, args }
  }
  private one() {
    return new JoinedQuery(this.db, this.ref, { ...this.options, limit: Math.min(1, this.options.limit ?? 1) })
  }
  async all() {
    const { sql, args } = this.statement()
    return (await this.db.query(this.dependencies, sql, args)).map((row) => this.ref.read(row))
  }
  async first() {
    return (await this.one().all())[0]
  }
  private get dependencies() {
    return dependencies([this.ref.source.name, this.ref.target.name], this.options)
  }
  watch() {
    return rows(this.db.observeRows(this.dependencies, this.statement()), this.ref)
  }
  watchFirst() {
    return first(this.db.observeRows(this.dependencies, this.one().statement()), this.ref)
  }
}
