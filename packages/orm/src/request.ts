import { trace, type QueryProfile, type QueryTrace } from './profile.ts'
import { bound } from './statement.ts'
import type { Database, Definition, Live, Run } from '@mofu-sync/client'
import type { Bundle } from '@mofu-sync/definition/schema'
import { type Query, Session, type Snapshot, type Store } from './index.ts'
import { ScopedSession } from './scope.ts'
import { byPrimaryKey, type PrimaryKey } from './write.ts'
import { type AnyTable, type Row, type Condition, type Order, type SQLValue, type Table, quote } from './table.ts'

/** Keep schema tables and the metadata consumed by derived queries on the
 * same revision clock, including commits made through a different connection. */
export async function installRevisions(sql: Run, bundle: Bundle, sync: boolean) {
  await sql('CREATE TABLE IF NOT EXISTS mofu_versions (name TEXT PRIMARY KEY NOT NULL, revision INTEGER NOT NULL)')
  const names = bundle.schema.tables.map(t => t.name)
  if (sync) {
    await sql("CREATE INDEX IF NOT EXISTS mofu_outcomes_actor ON mofu_outcomes(outcome ->> 'actor',outcome ->> 'table')")
    names.push('mofu_rows', 'mofu_partitions', 'mofu_outcomes', 'mofu_outbox', 'mofu_files')
  }
  for (const name of names) {
    await sql('INSERT OR IGNORE INTO mofu_versions(name,revision) VALUES(?,0)', [name])
    for (const event of ['INSERT', 'UPDATE', 'DELETE']) {
      const id = quote('mofu_observe_' + event + '_' + name)
      await sql(
        'CREATE TRIGGER IF NOT EXISTS ' +
          id +
          ' AFTER ' +
          event +
          ' ON ' +
          quote(name) +
          " BEGIN UPDATE mofu_versions SET revision=revision+1 WHERE name='" +
          name.replaceAll("'", "''") +
          "'; END",
      )
    }
  }
}

type ReadQuery<R extends object, O extends keyof R> = Pick<Query<R, O>, 'all' | 'first' | 'count' | 'select' | 'include' | 'includeMany'> & {
  where(condition: Condition<R>): ReadQuery<R, O>
  orderBy(...orders: Order<R>[]): ReadQuery<R, O>
  limit(count: number, offset?: number): ReadQuery<R, O>
}

type Scope<D extends Definition> = { definition: D; id: string }
type Versions = Map<string, number>

/** A read-only session valid only for the duration of the read callback. */
export class Reader<D extends Definition = Definition> {
  private readonly session: Session
  private readonly scoped?: ScopedSession<D>
  readonly actorID?: string
  readonly actorKind?: string
  private readonly reads = new Set<string>()
  private inspectNext = false
  private incomplete = false
  /** @internal */
  raw = false

  /** @internal */
  readonly extra = new Set<string>()
  constructor(sql: Run, scope?: Scope<D>, inspect?: Database['readTables']) {
    this.session = new Session(
      async (query, args) => {
        if (this.inspectNext) {
          this.inspectNext = false
          this.raw = true
          const found = await inspect?.(sql, query)
          if (!found?.length) this.incomplete = true
          for (const table of found ?? []) {
            this.reads.add(table)
            this.extra.add(table)
          }
        }
        return sql(query, args)
      },
      undefined,
      (tables) => {
        if (tables.includes('mofu_versions')) this.inspectNext = true
        else for (const name of tables) this.reads.add(name)
      },
    )
    if (scope) this.scoped = new ScopedSession(this.session, scope.definition, scope.id)
    this.actorID = scope?.id
    this.actorKind = scope?.definition.manifest.actor
  }

  from<R extends object, O extends keyof R, N extends D['manifest']['tables'][number]['name']>(
    table: Table<R, O, N>,
  ): ReadQuery<R, O> {
    return this.scoped?.from(table) ?? this.session.from(table)
  }

  find<T extends AnyTable & { name: D['manifest']['tables'][number]['name'] }>(
    table: T, key: NoInfer<PrimaryKey<T, D['manifest']['actor']>>,
  ): Promise<Row<T> | undefined> {
    return this.from<Row<T>, keyof Row<T>, T['name']>(table).where(byPrimaryKey(table, key, this.scoped?.kind)).first()
  }

  /** Bind actorID explicitly. Without dependency information, refresh on every commit. */
  readonly sql = bound((query, args) => {
    this.inspectNext = true
    return this.session.sql(query, args)
  })

  /** @internal */
  metadata(tables: string[], query: string, args: SQLValue[]) {
    for (const name of tables) this.reads.add(name)
    return this.session.sql(query, args)
  }

  versions(all: Versions) {
    if (this.incomplete) return
    const tracked: Versions = new Map()
    for (const name of this.reads) {
      const n = all.get(name)
      if (n === undefined) return
      tracked.set(name, n)
    }
    return tracked
  }
}

/** Reuse the request to share one live computation among subscribers. */
export class ReadRequest<T, D extends Definition = Definition> {
  private readonly live: Live<Snapshot<T>>
  private readonly read: (statements?: QueryTrace[]) => Promise<T>
  constructor(
    db: Pick<Store<object>, 'snapshot' | 'observe'>,
    read: (reader: Reader<D>) => Promise<T>,
    scope?: Scope<D>,
    inspect?: Database['readTables'],
    observeExtra = false,
  ) {
    this.read = statements => db.snapshot(sql => read(new Reader(statements ? trace(sql, statements) : sql, scope)))
    let generation = 0
    let previous: { deps?: Versions; schema?: number; value: T } | undefined
    this.live = db.observe(
      ['mofu_versions'],
      (watchExtra) => {
        const started = generation
        return db.snapshot(async (sql) => {
          const versions = new Map(
            (await sql('SELECT name,revision FROM mofu_versions')).map((r) => [String(r.name), Number(r.revision)]),
          )
          // SQLite can report only the base tables for count(*) on a view.
          // Include the schema version even if the view name was omitted.
          const schema = async () => Number((await sql('PRAGMA schema_version'))[0]!.schema_version)
          const cached = previous
          if (
            cached?.deps &&
            [...cached.deps].every(([name, n]) => versions.get(name) === n) &&
            (cached.schema === undefined || cached.schema === (await schema()))
          )
            return cached.value
          const reader = new Reader(sql, scope, inspect)
          previous = undefined
          const value = await read(reader)
          const deps = reader.versions(versions)
          const revision = reader.raw && deps ? await schema() : undefined
          if (started === generation) {
            // A view or raw query can touch app-owned tables without revision
            // triggers. Follow the active branch and release obsolete watches.
            if (observeExtra) watchExtra([...reader.extra].filter((name) => !versions.has(name)))
            previous = { value, deps, schema: revision }
          }
          return value
        })
      },
      () => {
        generation++
        previous = undefined
      },
    )
  }
  /** Evaluate once with timings and EXPLAIN QUERY PLAN in the same snapshot. */
  async profile(): Promise<QueryProfile<T>> {
    const statements: QueryTrace[] = []
    return { value: await this.read(statements), statements }
  }
  get() {
    return this.read()
  }
  watch() {
    return this.live
  }
}
