import { explain } from './profile.ts'
export type { PlanStep, QueryTrace, QueryProfile } from './profile.ts'
import { writeError } from './validation.ts'
import { byPrimaryKey, returning, write, Writer, type PrimaryKey } from './write.ts'
export type { PrimaryKey } from './write.ts'
import { ActiveReads, first, project, rows, total } from './observe.ts'
export type { Watch, ValueIterator } from './values.ts'
import { iterable, type Watch } from './values.ts'
import { equalResult } from './equal.ts'
import { ActorScope } from './scope.ts'
import { emptyDelivery, summary, type SyncAttempt } from './summary.ts'
export type { ActorDelivery, DeliverySummary, SyncAttempt } from './summary.ts'
import { installRevisions, ReadRequest, type Reader } from './request.ts'
export type { Page, PageOptions } from './page.ts'
export type { RecordKey, RecordStatus, DeliveryIssue } from './delivery.ts'
export { ActorScope, ScopedSession } from './scope.ts'
export { ReadRequest, type Reader } from './request.ts'
import { JoinedQuery, FamilyQuery, type Reference, type ChildSet } from './relations.ts'
export { Reference, JoinedQuery, FamilyQuery, type Family, type ChildSet, type Many, type Joined, type Related } from './relations.ts'
import { Projection, type Selected } from './select.ts'
import {
  type Database,
  type Definition,
  type FailedChange,
  type Files,
  type Mofu,
  type Run,
} from '@mofu-sync/client'
import type { Bundle } from '@mofu-sync/definition/schema'
import {
  type Column,
  Filter,
  clause,
  dependencies,
  condition,
  count,
  type Select,
  type Condition,
  type Order,
  type SQLValue,
  type Patch,
  type AnyTable,
  type Row as RecordOf,
  type Table,
  quote,
} from './table.ts'
import { migrate } from './migrate.ts'
import { reentry, bound, statement } from './statement.ts'
export {
  defineTable,
  add,
  type Table,
  type Filter,
  type Order,
  type Column,
  type SQLValue,
  type Row,
  type RowKey,
  type Condition,
} from './table.ts'
export { ValidationError, type ValidationIssue, type ValidationCode, type Bundle } from '@mofu-sync/definition/schema'
export type { InputSchema } from './validation.ts'
export type { Element, Scalar } from '@mofu-sync/definition/merge'
export type Attachment = import('@mofu-sync/definition').Reference<unknown>
import { checkInterval } from '@mofu-sync/client/options'
export { PendingChangesError, UnavailableError, AnotherIdentityError } from '@mofu-sync/client/options'

type Storage = { file: string; database?: never } | { database: Database; file?: never }
type Remote = { server: string; identity: string }
type Configuration = Storage & { snapshot?: never } & (Remote | { server?: never; identity?: string }) & {
  token?(): Promise<string | null>
  realtime?: boolean
  pollInterval?: number | false
  attachments?: Files
  formats?: import('@mofu-sync/definition/merge').Merged[]
  keepDays?: number
}
type FromBackup = {
  /** A private, writable in-memory copy. Network sync is disabled. */
  snapshot: Uint8Array | Blob
  identity?: string
  file?: never
  database?: never
  server?: never
}
export type OpenOptions = string | Configuration | FromBackup
type Opened<S extends object, O> = Store<S> & (O extends Remote ? { readonly sync: NonNullable<Store<S>['sync']> } : {})
type Shutdown = (options?: { force?: boolean }) => Promise<void>
type Row = Record<string, unknown>
type Execute = (sql: string, args?: SQLValue[]) => Promise<Row[]>
type ObserveRead<T> = (watchExtra: (tables: string[]) => void) => Promise<T>
type Observe = (tables: string[], changed: () => void, dispose?: () => void) => () => void
export type Snapshot<T> = { state: 'loading' } | { state: 'ready'; value: T } | { state: 'error'; error: unknown }

function notify(listeners: Iterable<() => void>) {
  // A failed UI observer must not prevent another screen from invalidating,
  // especially during sign-out when every observer needs to hide its rows.
  for (const listener of listeners) {
    try { listener() } catch (error) {
      if (typeof globalThis.reportError === 'function') globalThis.reportError(error)
      else console.error(error)
    }
  }
}

/** Share one read across subscribers. Coalesce invalidations while reading
 * and never publish a result from before the most recent commit. */
function live<T>(observe: Observe, tables: string[], read: ObserveRead<T>, idle?: () => void): Watch<T> {
  let current: Snapshot<T> = { state: 'loading' }
  let dirty = false,
    running = false,
    unsubscribe: undefined | (() => void)
  const listeners = new Map<() => void, (() => void) | undefined>()
  let extra: { key: string; release: () => void } | undefined
  const watchExtra = (names: string[]) => {
    const key = JSON.stringify(names.sort())
    if (!listeners.size || key === extra?.key) return
    const next = names.length ? { key, release: observe(names, refresh) } : undefined
    extra?.release()
    extra = next
  }
  const refresh = async () => {
    dirty = true
    if (running) return
    running = true
    try {
      while (dirty && listeners.size) {
        dirty = false
        let next: Snapshot<T>
        try {
          next = { state: 'ready', value: await read(watchExtra) }
          if (current.state === 'ready' && equalResult(next.value, current.value)) continue
        } catch (error) {
          next = { state: 'error', error }
        }
        if (dirty || !listeners.size) continue
        current = next
        notify([...listeners.keys()])
      }
    } finally {
      running = false
    }
  }
  // Closing an account must also discard cached rows and any read that
  // finishes after the underlying database observer is detached.
  const dispose = () => {
    // Iterators can be waiting for the first read. UI observers only need
    // to invalidate if they already received a visible result.
    const invalidate: (() => void)[] = []
    for (const [changed, closed] of listeners) {
      if (closed) invalidate.push(closed)
      else if (current.state !== 'loading') invalidate.push(changed)
    }
    listeners.clear()
    dirty = false
    unsubscribe?.()
    extra?.release()
    extra = undefined
    unsubscribe = undefined
    current = { state: 'loading' }
    idle?.()
    notify(invalidate)
  }
  return iterable<T>({
    get current() {
      return current
    },
    subscribe(listener, closed) {
      const wrapped = () => listener()
      const first = !unsubscribe
      unsubscribe ??= observe(tables, refresh, dispose)
      listeners.set(wrapped, closed)
      if (first) void refresh()
      return () => {
        if (listeners.delete(wrapped) && !listeners.size) dispose()
      }
    },
  })
}
export class Query<R extends object, D extends keyof R = never, A extends keyof R = never> {
  private readonly table: Table<R, D>
  private readonly db: Session
  private readonly options: Select<R>
  private readonly scope?: { kind: string; id: string }
  constructor(db: Session, table: Table<R, D>, options: Select<R> = {}, scope?: { kind: string; id: string }) {
    this.scope = scope
    this.db = db
    this.table = table
    this.options = options
  }
  private selection(): Select<R> {
    if (!this.scope) return this.options
    // Scope identifiers are exact even in databases imported with NOCASE.
    const owner = new Filter<R>({
      table: this.table.name,
      sql: quote(this.scope.kind) + ' COLLATE BINARY IS ?',
      args: [this.scope.id],
    })
    return { ...this.options, where: this.options.where ? owner.and(this.options.where) : owner }
  }
  include<T extends object, ID>(reference: Reference<R, T, ID>) {
    if (reference.source.name !== this.table.name) throw new Error('The reference belongs to ' + reference.source.name)
    return new JoinedQuery(this.db, reference, this.selection())
  }
  includeMany<C>(path: ChildSet<R, C>) {
    return new FamilyQuery(this.db, this.table, path, this.selection())
  }
  select<const F extends Selected<R>>(fields: F) {
    return new Selection(this.db, this.table.name, new Projection<R, F>(this.table.name, fields, this.selection()))
  }
  where(input: Condition<R>) {
    const filter = condition(this.table, input)
    return new Query<R, D, A>(
      this.db,
      this.table,
      { ...this.options, where: this.options.where?.and(filter) ?? filter },
      this.scope,
    )
  }
  orderBy(...orders: Order<R>[]) {
    return new Query<R, D, A>(this.db, this.table, { ...this.options, order: orders }, this.scope)
  }
  limit(n: number, offset = 0) {
    return new Query<R, D, A>(this.db, this.table, { ...this.options, limit: count(n), offset: count(offset) }, this.scope)
  }
  private get tables() {
    return dependencies([this.table.name], this.options)
  }
  private clause() {
    return clause(this.table.name, this.selection())
  }
  private statement() {
    const { sql, args } = this.clause()
    const fields = this.table.spec.columns.map((c) => quote(c.name)).join(',')
    return { sql: 'SELECT ' + fields + ' FROM ' + quote(this.table.name) + sql, args }
  }
  private one() {
    return this.limit(Math.min(1, this.options.limit ?? 1), this.options.offset)
  }
  private countStatement() {
    const { sql, args } = this.clause()
    return { sql: 'SELECT count(*) AS n FROM (SELECT 1 FROM ' + quote(this.table.name) + sql + ')', args }
  }
  /** Ask SQLite how it would run this query without fetching its rows. */
  explain() {
    return explain(this.db, this.tables, this.statement())
  }
  async all(): Promise<R[]> {
    const { sql, args } = this.statement()
    return (await this.db.query(this.tables, sql, args)).map((row) => this.table.read(row))
  }
  async first() {
    return (await this.one().all())[0]
  }
  async count() {
    const { sql, args } = this.countStatement()
    return total(await this.db.query(this.tables, sql, args))
  }
  watch() {
    return rows(this.db.observeRows(this.tables, this.statement()), this.table)
  }
  watchFirst() {
    return first(this.db.observeRows(this.tables, this.one().statement()), this.table)
  }
  watchCount() {
    return project(this.db.observeRows(this.tables, this.countStatement()), total)
  }
  private target() {
    if (!this.options.where || this.options.limit !== undefined || this.options.order?.length)
      throw new Error('Use a where filter without limit or orderBy to change rows. For a whole table, use SQL explicitly.')
    return this.selection().where!.on(this.table.name)
  }
  update(patch: Patch<R> & { [K in A]?: never }): Promise<void>
  update(patch: Patch<R> & { [K in A]?: never }, options: { returning: true }): Promise<R[]>
  async update(patch: Patch<R> & { [K in A]?: never }, options?: { returning: true }) {
    if (this.scope && Object.hasOwn(patch, this.scope.kind)) throw new Error('Cannot change actor in an actor scope')
    const { sql, args } = this.target()
    const fields = this.table.fields(patch, 'update')
    const values = fields.map(f => f.value)
    const value = (field: typeof fields[number]) => field.plus ? field.column + ' + ?' : '?'
    const changes = fields.map(f => f.column + ' = ' + value(f))
    const different = fields.map(f => f.column + ' COLLATE BINARY IS NOT (' + value(f) + ')')
    const update = this.table.spec.sync ? 'UPDATE OR ABORT ' : 'UPDATE '
    const query = update + quote(this.table.name) + ' SET ' + changes.join(', ') +
      ' WHERE (' + sql + ') AND (' + different.join(' OR ') + ')'
    try {
      return await this.modify(query, [...values, ...args, ...values], options)
    } catch (error) {
      throw writeError(error, this.table.spec)
    }
  }
  delete(): Promise<void>
  delete(options: { returning: true }): Promise<R[]>
  async delete(options?: { returning: true }) {
    const { sql, args } = this.target()
    return this.modify('DELETE FROM ' + quote(this.table.name) + ' WHERE ' + sql, args, options)
  }
  private async modify(query: string, args: SQLValue[], options?: { returning: true }): Promise<void | R[]> {
    const result = await this.db.sql(query + (options?.returning ? ' RETURNING ' + returning(this.table) : ''), args)
    if (options?.returning) return result.map(row => this.table.read(row))
  }
}

export class Session extends Writer {
  readonly sql: ReturnType<typeof bound<Promise<Row[]>>>
  private reads?: ActiveReads
  private readonly changes?: Observe
  private readonly tracking?: (tables: string[], query: string) => void
  constructor(execute: Execute, observe?: Observe, tracking?: (tables: string[], query: string) => void) {
    super((table, records, mode) => this.writing(tx => write(tx, table, records, mode)))
    this.tracking = tracking
    this.sql = bound(execute)
    this.changes = observe
  }
  query(tables: string[], sql: string, args?: SQLValue[], _extra?: (tables: string[]) => void) {
    this.tracking?.(tables, sql)
    return this.sql(sql, args)
  }
  from<R extends object, D extends keyof R>(table: Table<R, D>) {
    return new Query(this, table)
  }
  byKey<T extends AnyTable>(table: T, key: NoInfer<PrimaryKey<T>>) {
    return this.from<RecordOf<T>, keyof RecordOf<T>>(table).where(byPrimaryKey(table, key))
  }
  find<T extends AnyTable>(table: T, key: NoInfer<PrimaryKey<T>>) {
    return this.byKey(table, key).first()
  }
  /** @internal A transaction already holds the write lock. */
  writing<T>(body: (tx: Session) => Promise<T>) {
    return body(this)
  }
  /** @internal */
  observeRows(tables: string[], statement: { sql: string; args: SQLValue[] }) {
    return (this.reads ??= new ActiveReads()).watch(this, tables, statement)
  }
  observe<T>(tables: string[], read: ObserveRead<T>, idle?: () => void) {
    if (!this.changes) throw new Error('Subscribe outside a transaction')
    return live(this.changes, tables, read, idle)
  }
}

export class Store<S extends object> extends Session {
  readonly sync?: Mofu<S, readonly Definition[], Session>
  readonly tables: S
  private readonly definitions: readonly Definition[]
  private readonly db: Database
  private readonly stop = new Set<() => void>()
  private closed = false
  private readonly shutdown?: Shutdown
  private closing?: Promise<void>
  private readonly localOnly: boolean
  constructor(
    db: Database, tables: S, definitions: readonly Definition[],
    sync?: Mofu<S, readonly Definition[], Session>, shutdown?: Shutdown, localOnly = false,
  ) {
    super(
      (q, args) => this.transaction((tx) => tx.sql(q, args)),
      (tables, changed, dispose) => {
        if (this.closed) throw new Error('Database closed')
        const release = db.observe?.(tables, changed) ?? db.committed(changed)
        const stop = dispose ?? release
        this.stop.add(stop)
        return () => {
          this.stop.delete(stop)
          release()
        }
      },
    )
    this.definitions = definitions
    this.tables = tables
    this.sync = sync
    this.db = db
    this.shutdown = shutdown
    this.localOnly = localOnly
  }
  // Only hold the synchronous guard until the callback yields. Holding it
  // across await would reject unrelated UI events on the same connection.
  private invoking = false
  private invoke<A extends unknown[], T>(body: (...args: A) => T, ...args: A): T {
    const previous = this.invoking
    this.invoking = true
    try {
      return body(...args)
    } finally {
      this.invoking = previous
    }
  }
  private insideCallback() {
    return this.invoking || this.db.inTransactionCallback?.()
  }
  /** Generated SELECTs must coexist with a concurrent SQLite WAL writer. */
  override query(tables: string[], query: string, args?: SQLValue[], extra?: (tables: string[]) => void) {
    return this.snapshot(async (sql) => {
      // A custom expression can also read a view or table that predates Mofu.
      // Install that watch before releasing the snapshot to another writer.
      if (extra && tables.includes('mofu_versions') && this.db.observe && this.db.readTables) {
        const names = await this.db.readTables(sql, query)
        extra(names.filter((name) => !tables.includes(name)))
      }
      return sql(query, args)
    })
  }
  snapshot<T>(body: (sql: Run) => Promise<T>): Promise<T> {
    if (this.closed) throw new Error('Database closed')
    if (this.insideCallback()) return Promise.reject(reentry())
    const run = async (sql: Run) => {
      let active = true
      const readOnly = Number((await sql('PRAGMA query_only'))[0]?.query_only) === 1
      if (!readOnly) await sql('PRAGMA query_only=ON')
      try {
        return await this.invoke(body, (query, params) => {
          if (!active) throw new Error('The read transaction ended')
          return sql(statement(query, true), params)
        })
      } finally {
        active = false
        if (!readOnly) await sql('PRAGMA query_only=OFF')
      }
    }
    return this.db.readTransaction ? this.db.readTransaction(run) : this.db.transaction(run)
  }
  private checkActor(definition: Definition, id: string) {
    if (
      !id ||
      id === '.' ||
      id === '..' ||
      id.includes('\0') ||
      !id.isWellFormed() ||
      !this.definitions.some((d) => d.digest === definition.digest && d.manifest.actor === definition.manifest.actor)
    )
      throw new Error('Expected a generated sync actor and a valid id')
  }
  scope<D extends Definition>(definition: D, id: string) {
    this.checkActor(definition, id)
    return new ActorScope(this, definition, id)
  }
  /** Outstanding writes, file transfers and decisions across this file. */
  delivery() {
    return this.request(async reader => this.localOnly ? emptyDelivery() : summary(reader, null))
  }
  /** A connected store already sends in the background. Use this to request
   * an explicit pass, with a deadline, for actors with work at entry. */
  async syncPending(options?: { signal?: AbortSignal }): Promise<SyncAttempt[]> {
    if (!this.sync) throw new Error('Open this database with a server and identity to sync')
    options?.signal?.throwIfAborted()
    const outstanding = await this.delivery().get()
    const attempts: SyncAttempt[] = []
    for (const actor of outstanding.actors) {
      if (!actor.needsSync) continue
      options?.signal?.throwIfAborted()
      try {
        const definition = this.definitions.find((d) => d.manifest.actor === actor.kind)
        if (!definition) throw new Error('Unknown actor ' + actor.kind)
        await this.actor(definition, actor.id).sync(options)
        attempts.push({ actor })
      } catch (error) {
        options?.signal?.throwIfAborted()
        attempts.push({ actor, error })
      }
    }
    return attempts
  }
  profile<T>(read: (reader: Reader) => Promise<T>) {
    return this.request(read).profile()
  }
  request<T>(read: (reader: Reader) => Promise<T>) {
    return this.readRequest(read)
  }
  readRequest<T, D extends Definition = Definition>(
    read: (reader: Reader<D>) => Promise<T>,
    scope?: { definition: D; id: string },
  ) {
    return new ReadRequest<T, D>(this, reader => this.invoke(read, reader), scope, this.db.readTables?.bind(this.db), !!this.db.observe)
  }
  /** Recover rejected edits in the transaction that consumes their outcome. */
  onFailedChange(listener: (failed: FailedChange<S>, tx: Session) => unknown) {
    if (!this.sync) throw new Error('Open this database with a server and identity to receive sync outcomes')
    return this.sync.onFailedChange((failed, tx) => this.invoke(listener, failed, tx))
  }
  actor<D extends Definition>(definition: D, id: string) {
    if (!this.sync) throw new Error('Open this database with a server and identity to sync')
    return this.sync.actor(definition, id)
  }
  override writing<T>(body: (tx: Session) => Promise<T>) {
    return this.transaction(body)
  }
  transaction<T>(body: (tx: Session) => Promise<T>): Promise<T> {
    if (this.closed) throw new Error('Database closed')
    if (this.insideCallback()) return Promise.reject(reentry())
    return this.db.transaction(async (sql) => {
      let active = true
      try {
        return await this.invoke(
          body,
          new Session((q, args) => {
            if (!active) throw new Error('Transaction ended')
            return sql(statement(q), args)
          }),
        )
      } finally {
        active = false
      }
    })
  }
  async atomic<T>(definition: Definition, id: string, body: (tx: Session) => Promise<T>) {
    this.checkActor(definition, id)
    return this.transaction(async (tx) => {
      await tx.sql('INSERT INTO mofu_atomic SELECT 1,seq+1,?,0 FROM mofu_client', [definition.manifest.actor + '/' + id])
      const result = await this.invoke(body, tx)
      await tx.sql('DELETE FROM mofu_atomic')
      return result
    })
  }
  /** Includes every actor, local-only column and sync receipt in this file.
   * Keep the image private. Do not use a backup as a second active replica. */
  async export(): Promise<Uint8Array<ArrayBuffer>> {
    if (this.closed) throw new Error('Database closed')
    if (this.insideCallback()) throw reentry()
    if (!this.db.export) throw new Error('This SQLite adapter does not support exporting a backup')
    return this.db.export()
  }
  /** Release listeners immediately. A file opened by the SDK also drains
   * outstanding transactions and releases its SQLite connection. */
  close(options?: { force?: boolean }): Promise<void> {
    if (this.insideCallback()) return Promise.reject(reentry())
    if (!this.closed) {
      this.closed = true
      this.sync?.close()
      for (const release of this.stop) release()
      this.stop.clear()
    }
    if (options?.force && this.closing && this.shutdown) return this.shutdown(options)
    return this.closing ??= this.shutdown?.(options) ?? Promise.resolve()
  }
  async [Symbol.asyncDispose]() {
    await this.close()
  }
}

export function openDatabase<S extends object, O extends OpenOptions>(bundle: Bundle, tables: S, options: O): Promise<Opened<S, O>>
export async function openDatabase<S extends object>(bundle: Bundle, tables: S, options: OpenOptions): Promise<Store<S>> {
  const source = typeof options === 'string' ? { file: options } : options
  let config: Configuration
  let database: Database
  let shutdown: Shutdown | undefined
  if (source.snapshot !== undefined) {
    if (Object.keys(source).some(name => name !== 'snapshot' && name !== 'identity'))
      throw new Error('A snapshot is a local memory copy. Only snapshot and identity are supported.')
    const { snapshot } = await import('#sqlite')
    const owned = await snapshot(source.snapshot)
    shutdown = owned.close.bind(owned)
    config = { database: owned, identity: source.identity }
  } else config = source
  if ((config.file === undefined) === (config.database === undefined))
    throw new Error('Pass either a file name or an existing database adapter')
  if (config.file !== undefined) {
    if (!config.file || config.file.includes('\0')) throw new Error('Expected a database filename or :memory:')
    const { sqlite } = await import('#sqlite')
    const owned = sqlite(config.file)
    database = owned
    shutdown = owned.close.bind(owned)
  } else database = config.database
  try {
    // Shared tables always need change capture, even with no server or
    // credentials. Leave account checks and prior outboxes to the device
    // installer. Inspect and migrate the file under the same writer lock.
    if (!bundle.definitions.length && config.server === undefined && config.identity === undefined) {
      checkInterval(config.pollInterval)
      const local = await database.transaction(async sql => {
        if ((await sql("SELECT 1 FROM sqlite_schema WHERE name IN ('mofu_catalog','mofu_client') LIMIT 1")).length)
          return false
        await migrate(sql, bundle)
        await installRevisions(sql, bundle, false)
        return true
      })
      if (local) return new Store(database, tables, bundle.definitions, undefined, shutdown, true)
    }
    const { installSchema } = await import('@mofu-sync/client')
    const sync = await installSchema({
      ...config,
      database: withSessions(database),
      schema: tables,
      definitions: bundle.definitions,
      migrate: (sql) => migrate(sql, bundle),
      installed: (sql) => installRevisions(sql, bundle, true),
    })
    return new Store(database, tables, bundle.definitions, sync, shutdown)
  } catch (error) {
    await shutdown?.()
    throw error
  }
}
export { copy, type Copy, type Bound } from './copy.ts'
export { sql, countRows, countValues, countDistinct, sum, avg, min, max, type Expression } from './select.ts'
export { arrival, isPending } from './status.ts'

export class Selection<R, F extends Selected<R>> {
  private readonly db: Session
  private readonly table: string
  private readonly query: Projection<R, F>
  constructor(db: Session, table: string, query: Projection<R, F>) {
    this.db = db
    this.table = table
    this.query = query
  }
  groupBy(...by: Column<R, any>[]) {
    return new Selection(this.db, this.table, this.query.grouped(by))
  }
  /** Sort by a selected result, including a computed aggregate. */
  orderBy(key: keyof F & string, direction: 'asc' | 'desc' = 'asc') {
    return new Selection(this.db, this.table, this.query.ordered(key, direction))
  }
  limit(n: number, offset = 0) {
    return new Selection(this.db, this.table, this.query.limited(n, offset))
  }
  perGroup(n: number, ...by: Column<R, any>[]) {
    return new Selection(this.db, this.table, this.query.grouped(by, n))
  }
  explain() {
    return explain(this.db, this.query.tables, this.query.statement())
  }
  async all() {
    const { sql, args } = this.query.statement()
    return this.query.read(await this.db.query(this.query.tables, sql, args))
  }
  async first() {
    const { sql, args } = this.query.one()
    return this.query.read(await this.db.query(this.query.tables, sql, args))[0]
  }
  watchFirst() {
    const source = this.db.observeRows(this.query.tables, this.query.one())
    return project(source, values => this.query.read(values)[0], this.query.decoder(true))
  }
  watch() {
    const source = this.db.observeRows(this.query.tables, this.query.statement())
    return project(source, values => this.query.read(values), this.query.decoder(false))
  }
}

/** Provide the same query API to sync callbacks as to local transactions. */
export function withSessions(database: Database): Database<Session> {
  return {
    tabs: database.tabs,
    committed: (fn) => database.committed(fn),
    alone: (fn) => database.alone(fn),
    observe: database.observe?.bind(database),
    readTables: database.readTables?.bind(database),
    transaction: (body) =>
      database.transaction(async (sql) => {
        let active = true
        const session = new Session((query, args) => {
          if (!active) throw new Error('Transaction ended')
          return sql(statement(query), args)
        })
        try {
          return await body(sql, session)
        } finally {
          active = false
        }
      }),
  }
}
export { syncToken } from './credential.ts'
export * from './logical.ts'
