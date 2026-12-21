import { querySession } from './observe.ts'
import type { Joined, Reference } from './relations.ts'
import type { Actor, Definition, Waiting } from '@mofu-sync/client'
import { Query, type Store, type Session } from './index.ts'
import { type RecordKey, type DeliveryIssue, issue, status } from './delivery.ts'
import { byPrimaryKey, write, Writer, type PrimaryKey } from './write.ts'
import type { AnyTable, Row, Table } from './table.ts'
import { type PageOptions, page } from './page.ts'
import { summary } from './summary.ts'
import type { Reader } from './request.ts'

type Names<D extends Definition> = D['manifest']['tables'][number]['name']
type Kind<D extends Definition> = D['manifest']['actor']
type Owner<D extends Definition, R> = string extends Kind<D> ? never : Extract<Kind<D>, keyof R>

/** A generated actor's local view. Raw SQL on the underlying session is
 * explicit and must always bind the actor id itself. */
export class ScopedSession<D extends Definition> extends Writer<Names<D>, Kind<D>> {
  protected readonly session: Session
  protected readonly definition: D
  readonly id: string
  readonly kind: Kind<D>
  constructor(session: Session, definition: D, id: string) {
    super((table, records, mode) => {
      this.validate(table)
      return session.writing(tx => write(tx, table, records, mode, this))
    })
    this.session = session
    this.definition = definition
    this.kind = definition.manifest.actor
    this.id = id
  }

  /** @internal */
  get [querySession]() { return this.session }

  protected validate(table: Table<any, any>) {
    if (table.spec.sync?.actor !== this.kind || !this.definition.manifest.tables.some((t) => t.name === table.name))
      throw new Error('Table ' + table.name + ' is outside the ' + this.kind + ' scope')
  }

  from<R extends object, O extends keyof R, N extends Names<D>>(table: Table<R, O, N>) {
    this.validate(table)
    return new Query<R, O, Owner<D, R>>(this.session, table, {}, this)
  }
  byKey<T extends AnyTable & { name: Names<D> }>(table: T, key: NoInfer<PrimaryKey<T, Kind<D>>>) {
    return this.from<Row<T>, keyof Row<T>, T['name']>(table).where(byPrimaryKey(table, key, this.kind))
  }
  find<T extends AnyTable & { name: Names<D> }>(table: T, key: NoInfer<PrimaryKey<T, Kind<D>>>) {
    return this.byKey(table, key).first()
  }
}

export class ActorScope<D extends Definition, S extends object> extends ScopedSession<D> {
  private readonly store: Store<S>
  constructor(store: Store<S>, definition: D, id: string) {
    super(store, definition, id)
    this.store = store
  }
  get actor(): Actor<D, Session> {
    return this.store.actor(this.definition, this.id)
  }
  sync(options?: Parameters<Actor<D>['sync']>[0]) {
    return this.actor.sync(options)
  }
  hold() {
    return this.actor.hold()
  }
  get partition(): Actor<D>['partition'] {
    const actor = this.actor
    return actor.partition.bind(actor)
  }
  get loadRows(): Actor<D>['loadRows'] {
    const actor = this.actor
    return actor.loadRows.bind(actor)
  }
  /** Request distinct missing keys. Watch the original query for changes. */
  async loadMissing<R extends object, T extends object, ID>(
    link: Reference<R, T, ID>,
    rows: readonly NoInfer<Joined<R, T, ID>>[],
    options?: Waiting,
  ) {
    this.validate(link.source)
    this.validate(link.target)
    const keys = link.target.spec.key.filter((key) => key !== this.kind)
    if (keys.length !== 1) throw new Error('Expected a single target key')
    const ids = new Set<ID>()
    for (const { row, related } of rows) {
      if (related.state !== 'unavailable') continue
      if (row[this.kind as keyof R] !== this.id) throw new Error('The reference belongs to another actor')
      ids.add(related.id)
    }
    if (ids.size) {
      // The generated descriptor carries the key name at runtime.
      const actor = this.store.actor<Definition>(this.definition, this.id)
      const target: AnyTable = link.target
      await actor.loadRows(
        target,
        Array.from(ids, (id) => ({ [keys[0]!]: id })),
        options,
      )
    }
    return ids.size
  }
  transaction<T>(body: (tx: ScopedSession<D>) => Promise<T>) {
    return this.store.transaction((tx) => body(new ScopedSession(tx, this.definition, this.id)))
  }
  atomic<T>(body: (tx: ScopedSession<D>) => Promise<T>) {
    return this.store.atomic(this.definition, this.id, (tx) => body(new ScopedSession(tx, this.definition, this.id)))
  }
  page<T extends AnyTable & { name: Names<D> }>(table: T, options: NoInfer<PageOptions<D, T>>) {
    this.validate(table)
    return this.request((db) => page(db, table, options))
  }
  delivery() {
    return this.request((reader) => summary(reader, this.kind + '/' + this.id))
  }
  status<T extends AnyTable & { name: Names<D> }>(table: T, key: NoInfer<RecordKey<T, D>>) {
    this.validate(table)
    return this.request((db) => status(db, this.kind + '/' + this.id, table, key))
  }
  /** Dismiss or correct one failure, at most once per local file. */
  resolve(failure: DeliveryIssue, correct?: (tx: ScopedSession<D>) => Promise<unknown>) {
    if (failure.actor !== this.kind + '/' + this.id) throw new Error('The failure belongs to a different actor')
    return this.store.transaction(async (tx) => {
      const [row] = await tx.sql("SELECT outcome FROM mofu_outcomes WHERE id=? AND outcome ->> 'actor'=?", [
        failure.id,
        failure.actor,
      ])
      if (!row) return false
      const stored = issue(failure.id, String(row.outcome))
      if (
        stored.table !== failure.table ||
        stored.change !== failure.change ||
        JSON.stringify(stored.key) !== JSON.stringify(failure.key) ||
        JSON.stringify(stored.failure) !== JSON.stringify(failure.failure)
      )
        throw new Error('This is a different failure')
      await tx.sql('DELETE FROM mofu_outcomes WHERE id=?', [failure.id])
      await correct?.(new ScopedSession(tx, this.definition, this.id))
      return true
    })
  }
  profile<T>(read: (db: Reader<D>) => Promise<T>) {
    return this.request(read).profile()
  }
  request<T>(read: (db: Reader<D>) => Promise<T>) {
    return this.store.readRequest(read, { definition: this.definition, id: this.id })
  }
}
