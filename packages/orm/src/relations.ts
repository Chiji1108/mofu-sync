import { explain } from './profile.ts'
import { first, rows, project } from './observe.ts'
import { clause, count, dependencies, quote, type Select, type Table } from './table.ts'
import type { TableIR } from '@mofu-sync/definition/schema'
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
  private get reverse(): Step {
    return { from: this.target.name, table: this.source.spec, left: this.target.spec.columns[this.key]!.name, right: String(this.column) }
  }
  private children<C>(more: Step[], read: ChildReader<C>, joined = false) {
    const field = this.source.spec.columns.findIndex(c => c.name === this.column)
    return new Many(this.target, [this.reverse, ...more], (rows, offset) =>
      rows[0]!['f' + (offset + field)] === null ? [] : read(rows, offset), joined)
  }
  get many(): Many<T, R> {
    return this.children([], (rows, offset) => rows.map(row => this.source.read(unpack(this.source.spec, row, offset))))
  }
  /** Follow a second reference on each child, keeping the junction row. */
  including<U extends object, Key>(link: Reference<R, U, Key>): Many<T, Joined<R, U, Key>> {
    const { left, right } = link.reverse
    const step = { from: link.source.name, table: link.target.spec, left: right, right: left }
    return this.children([step], (rows, offset) => rows.map(row => link.read({
      ...unpack(this.source.spec, row, offset),
      ...unpack(link.target.spec, row, offset + this.source.spec.columns.length, link.prefix),
    })), true)
  }
  /** Group another reverse collection under each child. */
  includingMany<C>(next: ChildSet<R, C>): Many<T, Family<R, C>> {
    const path = next.many
    const key = this.source.spec.columns.findIndex(c => c.name === path.steps[0]!.left)
    return this.children(path.steps, (rows, offset) => families(this.source, path, rows, offset, offset + key), path.joined)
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
  explain() {
    return explain(this.db, this.dependencies, this.statement())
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

export type Family<Parent, Child> = { row: Parent; children: Child[] }
type Raw = Record<string, unknown>
type Step = { from: string; table: TableIR; left: string; right: string }
type ChildReader<C> = (rows: Raw[], offset: number) => C[]

/** A reverse path starts at a generated reference. Each level has at most
 * one collection, avoiding products between independent sibling collections. */
export interface ChildSet<P extends object, C> {
  readonly many: Many<P, C>
}

export class Many<P extends object, C> implements ChildSet<P, C> {
  readonly parent: Table<P, any>
  readonly steps: Step[]
  readonly read: ChildReader<C>
  readonly joined: boolean
  /** @internal */
  constructor(parent: Table<P, any>, steps: Step[], read: ChildReader<C>, joined = false) {
    this.parent = parent
    this.steps = steps
    this.read = read
    this.joined = joined
  }
  get many() {
    return this
  }
}

function unpack(table: TableIR, row: Raw, offset: number, prefix?: string) {
  return Object.fromEntries(table.columns.map((c, i) => [prefix === undefined ? c.name : prefix + i, row['f' + (offset + i)]]))
}

// SQLite sorts each level by its binary key. A non-root parent has a
// single referenced identity, unique within the enclosing actor.
function families<P extends object, C>(table: Table<P, any>, path: Many<P, C>, rows: Raw[], offset: number, key: number) {
  const result: Family<P, C>[] = []
  const child = offset + table.spec.columns.length
  for (let start = 0; start < rows.length;) {
    const first = rows[start]!
    let end = start + 1
    while (end < rows.length && rows[end]!['f' + key] === first['f' + key]) end++
    result.push({ row: table.read(unpack(table.spec, first, offset)), children: path.read(rows.slice(start, end), child) })
    start = end
  }
  return result
}

export class FamilyQuery<P extends object, C> {
  private readonly db: Session
  private readonly root: Table<P, any>
  private readonly path: Many<P, C>
  private readonly options: Select<P>
  constructor(db: Session, root: Table<P, any>, path: ChildSet<P, C>, options: Select<P>) {
    this.db = db
    this.root = root
    this.path = path.many
    this.options = options
    if (this.path.parent.name !== root.name) throw new Error('Expected a reference to ' + root.name)
  }
  private get tables() {
    return dependencies([this.root.name, ...this.path.steps.map(s => s.table.name)], this.options)
  }
  private statement(one = false) {
    const root = this.root.spec
    const { order = [], where } = this.options
    const limit = one ? Math.min(1, this.options.limit ?? 1) : this.options.limit
    const terms = [...order.map(o => o.on(root.name)), ...root.key.map(k => quote(k) + ' COLLATE BINARY')]
    const sorting = 'ORDER BY ' + terms.join(',')
    const parameters = order.flatMap(o => o.args)
    const filter = where?.on(root.name)
    const fields = ['p0.f0 AS f0']
    const sort = ['p0.f0']
    const joins: string[] = []
    // Give the derived root columns positional names. Existing SQLite files
    // may already have columns called f0 or rowid.
    const columns = root.columns.map((c, i) => quote(c.name) + ' AS f' + (i + 1))
    const head = 'SELECT row_number() OVER (' + sorting + ') AS f0,' + columns.join(',') + ' FROM ' + quote(root.name)
    const page = limit === undefined ? '' : ' ' + sorting + ' LIMIT ' + count(limit) + ' OFFSET ' + count(this.options.offset ?? 0)
    const parents = head + (filter ? ' WHERE ' + filter.sql : '') + page
    fields.push(...columns.map((_, i) => 'p0.f' + (i + 1) + ' AS f' + (i + 1)))
    let previous = root
    for (const [n, edge] of this.path.steps.entries()) {
      const { table, left, right } = edge
      const actor = table.sync?.actor
      if (previous.name !== edge.from || actor !== previous.sync?.actor) throw new Error('Incompatible relation to ' + table.name)
      const a = (name: string) => 'p' + n + '.' + (n ? quote(name) : 'f' + (1 + root.columns.findIndex(c => c.name === name)))
      const b = (name: string) => 'p' + (n + 1) + '.' + quote(name)
      const on = b(right) + ' COLLATE BINARY = ' + a(left) + (actor ? ' AND ' + b(actor) + ' COLLATE BINARY IS ' + a(actor) : '')
      joins.push(' LEFT JOIN ' + quote(table.name) + ' AS p' + (n + 1) + ' ON ' + on)
      for (const col of table.columns) fields.push(b(col.name) + ' AS f' + fields.length)
      for (const key of table.key) sort.push(b(key) + ' COLLATE BINARY')
      previous = table
    }
    return {
      sql: 'SELECT ' + fields.join(',') + ' FROM (' + parents + ') AS p0' + joins.join('') + ' ORDER BY ' + sort.join(','),
      args: [...parameters, ...(filter?.args ?? []), ...(page ? parameters : [])],
    }
  }
  private read(rows: Raw[]) {
    return families(this.root, this.path, rows, 1, 0)
  }
  explain() {
    return explain(this.db, this.tables, this.statement())
  }
  async all() {
    const { sql, args } = this.statement()
    return this.read(await this.db.query(this.tables, sql, args))
  }
  async first() {
    const { sql, args } = this.statement(true)
    return this.read(await this.db.query(this.tables, sql, args))[0]
  }
  watch() {
    const live = this.db.observeRows(this.tables, this.statement())
    return project(live, rows => this.read(rows), 'family:' + this.path.joined)
  }
  watchFirst() {
    const live = this.db.observeRows(this.tables, this.statement(true))
    return project(live, rows => this.read(rows)[0], 'family:first:' + this.path.joined)
  }
}
