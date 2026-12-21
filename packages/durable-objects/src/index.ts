// The public Worker API. All policy functions live here on the server.
// Both the contract and the typed row codecs come from the generated SDK.
import { DurableObject } from 'cloudflare:workers'
import { breaks, digest, type Definition, type Manifest } from '@mofu-sync/definition'
import { mapping, type Column as MappedColumn } from '@mofu-sync/definition/mapping'
import { fromBase64, toBase64 } from '@mofu-sync/definition/merge'
import {
  type Column,
  type AnyTable,
  type Bound,
  type Row,
  type Fields,
  type RowKey,
  type Patch,
} from '@mofu-sync/orm/table'
import { call, Rejected, type Access } from '@mofu-sync/server'
import { type Answered, type Asked } from './files.ts'
import { SyncActor as Host, type ActorOptions, type Entry, type Key, type Stream, type Value, type Values } from './actor.ts'
import { Copies } from './copy.ts'
import { Db, type Visibility } from './query.ts'
import { guards, migrate, validators } from './validate.ts'

export { Db, arrival, isVisibleTo, isVisibleToEveryone, type Visibility } from './query.ts'
export { NotApplied, Rejected, type Access } from '@mofu-sync/server'
export { type Row, add, copy } from '@mofu-sync/orm/table'
export { credentials, type Stream } from './actor.ts'
export { routeSync } from './route.ts'
export { custom, type Merged, type Payload } from '@mofu-sync/definition/merge'
export type { Definition, Manifest } from '@mofu-sync/definition'
export const reject = (reason: string) => new Rejected(reason)

export type Schema = Record<string, AnyTable>
export type Project<S extends Schema = Schema> = {
  readonly definition: Definition
  readonly tables: S
  readonly migrations: readonly { name: string; checksum: string; statements: readonly string[] }[]
}
/** Require the Worker to route every actor exported by one generated
 * server module. A new actor makes a missing binding a type error. */
export type ActorBindings<Server> = Record<
  Extract<Server[keyof Server], Project>['definition']['manifest']['actor'],
  DurableObjectNamespace
>
export type Resolution<V> = 'latestEdit' | ((change: { current: V; incoming: V; conflict: boolean }) => V | Rejected)

/** Resolve competing value writes after decoding, before applying the write policy. */
export const resolve = {
  latestEdit: () => 'latestEdit' as const,
  rejectConflict:
    () =>
    <V>({ incoming, conflict }: { incoming: V; conflict: boolean }) =>
      conflict ? reject('it was changed meanwhile') : incoming,
  first:
    () =>
    <V>({ current, incoming }: { current: V; incoming: V }) =>
      current ?? incoming,
  max:
    (): Resolution<number> =>
    ({ current, incoming }) =>
      Math.max(current, incoming),
  min:
    (): Resolution<number> =>
    ({ current, incoming }) =>
      Math.min(current, incoming),
  any:
    (): Resolution<boolean> =>
    ({ current, incoming }) =>
      current || incoming,
  all:
    (): Resolution<boolean> =>
    ({ current, incoming }) =>
      current && incoming,
}

export class Members {
  readonly table: string
  readonly name: string
  constructor(table: string, name: string) {
    this.table = table
    this.name = name
  }
}

/** Revokes live access automatically and distinguishes leaving and rejoining. */
export const memberOf = <R extends object>(column: Column<R, string>) => new Members(column.table, column.field.name)

export type Write<T extends AnyTable> = {
  table: T['name']
  identity: string
  installation?: string
  before: Row<T> | null
  after: Row<T> | null
  changed: { values: Partial<Row<T>>; added: Partial<Record<Fields<T>, number>> }
}
export type Answer<T extends AnyTable> = void | Rejected | ({ values?: Partial<Row<T>> } & Visibility)
type Check<T extends AnyTable> = (write: Write<T>, db: Db) => Answer<T>
type Relay = (identity: string, value: unknown, db: Db) => void | Rejected | { hiddenFrom: string[] }

export type RowChange<S extends Schema> = {
  [T in keyof S]:
    | { table: T; kind: 'insert'; row: Row<S[T]> }
    | { table: T; kind: 'update'; row: Row<S[T]>; was: Partial<Row<S[T]>> }
    | { table: T; kind: 'delete'; row: Row<S[T]> }
}[keyof S]
type Changed<S extends Schema> = { version: number; late: boolean; changes: RowChange<S>[] }
export type Changes<P extends Project> = Changed<P['tables']>
export type Writer<S extends Schema> = {
  tables: AnyTable[]
  onChange(changes: Changed<S>, mofu: Mofu<S>): void | undefined
}

export type Options<S extends Schema> = Pick<
  ActorOptions,
  'attachments' | 'formats' | 'pageSize' | 'partTimeout' | 'partBytes' | 'copiesMaxBytes'
> & {
  /** Each table needs an explicit rule. 'anyone' means connected writers only. */
  writes: { [T in keyof S]: 'server' | 'anyone' | Check<S[T]> }
  connect: Members | ((identity: string, db: Db) => Access)
  alsoAccept?: readonly (Manifest | Definition)[]
  /** Set up additional server-only tables after migrations, once per wake. */
  initialize?(sql: DurableObjectStorage['sql']): void | undefined
  tombstoneRetention?: number
  resolutions?: { [T in keyof S]?: { [K in Fields<S[T]>]?: Resolution<Row<S[T]>[K]> } }
  relay?: { presence?: Relay; broadcast?: Relay }
  copies?: Bound[]
  writers?: Writer<S>[]
  /** Synchronous. Failed hooks are rolled back separately and replayed in order. */
  onChange?(changes: Changed<S>, mofu: Mofu<S>): void | undefined
  downstream?: { stream: Stream; tables: { [T in keyof S]?: true | { without: Fields<S[T]>[] } } }
}

export type Mofu<S extends Schema> = {
  db: Db
  insert<T extends S[keyof S]>(table: T, row: NoInfer<T['$inferInsert']>, visibility?: Visibility): void
  update<T extends S[keyof S]>(table: T, key: NoInfer<RowKey<T>>, values: NoInfer<Patch<Row<T>>>): void
  reset<T extends S[keyof S]>(table: T, key: NoInfer<RowKey<T>>, values: NoInfer<Partial<Row<T>>>): void
  delete<T extends S[keyof S]>(table: T, key: NoInfer<RowKey<T>>): void
  /** Apply an external snapshot once, ignoring stale and duplicate deliveries.
   * The watermark and all writes commit in the same transaction. */
  receive(source: string, revision: number, apply: () => void | undefined): boolean
  transaction(writes: () => void | undefined): void
  recheckAccess(identity: string): void
  broadcast(event: unknown): void
}

const fail = (message: string): never => {
  throw new Error(message)
}
const visibilityOf = ({ hiddenFrom, visibleTo }: Visibility) => ({ exclude: hiddenFrom, include: visibleTo })
const hosts = new WeakMap<object, Host>()
const taking = new WeakMap<object, Copies>()
const hostOf = (mofu: object) => hosts.get(mofu) ?? fail('Initialize this.mofu with actor(this.ctx, …)')

function read(c: MappedColumn, value: Value) {
  if (value === null) return null
  return c.mapFromDriverValue(c.getSQLType() === 'blob' ? fromBase64(value as string) : value)
}
function encode(c: MappedColumn, value: unknown): Value {
  const stored = c.mapToDriverValue(value)
  return c.getSQLType() === 'blob' && stored !== null ? toBase64(stored as Uint8Array) : (stored as Value)
}
class Mapped {
  readonly table: AnyTable
  private readonly fields: Record<string, MappedColumn>
  constructor(table: AnyTable) {
    this.table = table
    this.fields = table[mapping].columns
  }
  row(values: Values) {
    return Object.fromEntries(Object.entries(this.fields).map(([k, c]) => [k, read(c, values[k] ?? null)]))
  }
  some(values: Values) {
    return Object.fromEntries(Object.entries(values).map(([k, v]) => [k, read(this.fields[k]!, v)]))
  }
  values(row: object): Values {
    return Object.fromEntries(
      Object.entries(row)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => {
          if (!Object.hasOwn(this.fields, k)) fail('Unknown column ' + this.table.name + '.' + k)
          return [k, encode(this.fields[k]!, v)]
        }),
    )
  }
  prepare(input: object, mode: 'insert' | 'update') {
    const values: Values = {}
    const amounts: Record<string, number> = {}
    for (const { name, value, plus } of this.table.fields(input, mode)) {
      if (plus) amounts[name] = value as number
      else values[name] = value instanceof Uint8Array ? toBase64(value) : value
    }
    return { values, amounts }
  }
  keyOf(input: object): Key {
    const values = this.values(input),
      key = this.table.spec.key
    if (key.length !== Object.keys(values).length || !key.every((k) => Object.hasOwn(values, k)))
      fail('Identify a row by its key: ' + key.join(', '))
    return key.map((k) => values[k]!)
  }
}

function contracts(project: Project, older: readonly (Manifest | Definition)[]) {
  const { definition, tables } = project
  const accepted = new Set([definition.digest])
  for (const entry of older) {
    const old = 'manifest' in entry ? entry.manifest : entry
    const had = (table: string, column: string) => old.tables.find((t) => t.name === table)?.columns.some((c) => c.name === column)
    const current = definition.manifest
    const eased = {
      ...current,
      tables: current.tables.map((t) => ({
        ...t,
        columns: t.columns.map((c) => ({
          ...c,
          nullable: c.nullable || (!had(t.name, c.name) && tables[t.name]![mapping].columns[c.name]!.default !== undefined),
        })),
      })),
    }
    const incompatible = breaks(old, eased)
    if (incompatible.length) fail('Incompatible contract ' + digest(old) + ': ' + incompatible.join('; '))
    accepted.add(digest(old))
  }
  return accepted
}

function rules(project: Project, rules: Options<Schema>['resolutions']): ActorOptions['resolutions'] {
  const policies = new Map<string, Record<string, Resolution<any> | undefined>>()
  for (const [name, custom] of Object.entries(rules ?? {})) {
    if (!Object.hasOwn(project.tables, name)) fail('Unknown resolution table ' + name)
    policies.set(name, { ...custom })
  }
  for (const table of Object.values(project.tables)) {
    for (const c of table.spec.columns) {
      if (!c.resolve) continue
      const policy = policies.get(table.name) ?? {}
      if (Object.hasOwn(policy, c.name)) fail('Resolution already declared in the schema for ' + table.name + '.' + c.name)
      policy[c.name] = resolve[c.resolve]()
      policies.set(table.name, policy)
    }
  }
  return Object.fromEntries(
    [...policies].map(([table, policy]) => {
      const columns = project.tables[table]![mapping].columns
      return [
        table,
        Object.fromEntries(
          Object.entries(policy!).map(([name, rule]) => {
            const field = project.definition.manifest.tables.find((t) => t.name === table)?.columns.find((c) => c.name === name)
            if (
              !field ||
              field.representation !== 'value' ||
              (field.format && !field.format.startsWith('scalar/')) ||
              field.attachment
            )
              fail('Expected a plain value column at ' + table + '.' + name)
            const c = columns[name]!
            if (rule === 'latestEdit') return [name, rule]
            return [
              name,
              ({ current, incoming, conflict }: { current: Value; incoming: Value; conflict: boolean }) => {
                const value = rule!({ current: read(c, current), incoming: read(c, incoming), conflict })
                return value instanceof Rejected ? value : encode(c, value)
              },
            ]
          }),
        ),
      ]
    }),
  )
}

/** Bind one generated actor to this Durable Object. The server supplies
 * access, conflict resolution and cross-actor delivery separately. */
export function actor<S extends Schema>(ctx: DurableObjectState, project: Project<S>, options: Options<NoInfer<S>>): Mofu<S> {
  const { manifest } = project.definition
  const { connect, relay, writers = [], onChange } = options
  if (!connect) fail('Define who can connect to ' + manifest.actor)
  const writes = options.writes as Record<string, 'server' | 'anyone' | Check<AnyTable>>
  const tables = new Map(Object.entries(project.tables).map(([name, table]) => [name, new Mapped(table)]))
  const mappedOf = (table: AnyTable) => {
    const of = tables.get(table.name)
    if (!of || of.table !== table) return fail('Unknown actor table ' + table.name)
    return of
  }
  for (const { name } of manifest.tables) {
    if (!tables.has(name) || !Object.hasOwn(writes, name) || !writes[name]) fail('Specify who can write "' + name + '" in writes')
  }
  const checks = guards(project)
  const taken = contracts(project, options.alsoAccept ?? [])
  const db = new Db(ctx.storage.sql, Object.values(project.tables))
  const members = connect instanceof Members ? membersOf(connect, manifest) : undefined
  const access = (identity: string) =>
    members ? members.access(ctx, identity) : (connect as Exclude<typeof connect, Members>)(identity, db)
  const asked = (check?: Relay) =>
    check &&
    ((identity: string, what: unknown) => {
      const answer = check(identity, what, db)
      return answer instanceof Rejected || !answer ? answer : { exclude: answer.hiddenFrom }
    })
  const written = new Set<AnyTable>()
  for (const writer of writers)
    for (const table of writer.tables) {
      mappedOf(table)
      if (writes[table.name] !== 'server') fail('Only the server may write derived table "' + table.name + '"')
      if (written.has(table) || options.copies?.some((b) => b.copy.into === table))
        fail('Only one writer or copy may own "' + table.name + '"')
      written.add(table)
    }

  const copies = options.copies?.length
    ? new Copies(ctx, {
        copies: options.copies,
        synced: (table) => tables.get(table.name)?.table === table,
        follows: (table) => manifest.tables.some((t) => t.name === table.name && t.parent !== undefined),
        serverOnly: (table) => writes[table.name] === 'server',
        may: (identity) => access(identity) != null,
        writer: () => host,
        keys: (table) => tables.get(table)!.table.spec.key,
      })
    : undefined

  const host: Host = new Host(ctx, {
    manifest,
    takes: (contract) => taken.has(contract),
    migrate: async () => {
      migrate(ctx.storage, project.migrations)
      if (options.initialize) ctx.storage.transactionSync(() => call(options.initialize!, ctx.storage.sql))
      copies?.begin()
    },
    tombstoneRetention: options.tombstoneRetention ?? 90 * 24 * 60 * 60 * 1000,
    connect: access,
    partBytes: options.partBytes,
    pageSize: options.pageSize,
    partTimeout: options.partTimeout,
    copiesMaxBytes: options.copiesMaxBytes,
    attachments: options.attachments,
    downstream: options.downstream && {
      stream: options.downstream.stream,
      tables: Object.fromEntries(Object.entries(options.downstream.tables).flatMap(([k, v]) => (v ? [[k, v] as const] : []))),
    },
    formats: options.formats,
    validators: validators(project),
    resolutions: rules(project, options.resolutions),
    delivery: copies,
    ending: copies && (() => copies.end()),
    relay: { presence: asked(relay?.presence), broadcast: asked(relay?.broadcast) },
    within:
      (members || copies) &&
      ((entry) => {
        for (const who of members?.changed(entry) ?? []) host.recheck(who)
        copies?.note(entry, members?.touched(entry))
      }),
    check(write) {
      const { table, before, after, changed } = write
      const policy = writes[table]
      if (policy !== 'anyone' && typeof policy !== 'function') return reject('only the server writes this')
      const invalid = checks.get(table)?.(write)
      if (invalid) return invalid
      if (policy === 'anyone') return
      const of = tables.get(table)!
      const answer = policy(
        {
          ...write,
          before: before && of.row(before),
          after: after && of.row(after),
          changed: { values: of.some(changed.values), added: changed.added },
        },
        db,
      )
      if (!answer || answer instanceof Rejected) return answer
      const values = answer.values && of.values(answer.values)
      if (values)
        for (const c of of.table.spec.columns)
          if (c.extension && Object.hasOwn(values, c.name) && values[c.name] !== after?.[c.name])
            return reject('Edit extension data with the server codec')
      return { values, ...visibilityOf(answer) }
    },
    changed:
      onChange || writers.length
        ? ({ version, changes, late }) => {
            const told = {
              version,
              late: late ?? false,
              changes: changes.map((c) => {
                const of = tables.get(c.table)!
                return { table: c.table, kind: c.kind, row: of.row(c.row), ...(c.kind === 'update' && { was: of.some(c.was) }) }
              }) as RowChange<S>[],
            }
            for (const writer of writers) call(writer.onChange.bind(writer), told, made)
            if (onChange) call(onChange.bind(options), told, made)
          }
        : undefined,
  })

  const made: Mofu<S> = {
    db,
    insert(table, row, visibility = {}) {
      host.insert(table.name, mappedOf(table).prepare(row, 'insert').values, visibilityOf(visibility))
    },
    update(table, key, values) {
      const of = mappedOf(table)
      const { values: set, amounts } = of.prepare(values, 'update')
      host.update(table.name, of.keyOf(key), set, amounts)
    },
    reset(table, key, values) {
      const of = mappedOf(table)
      host.restartColumns(table.name, of.keyOf(key), of.prepare(values, 'update').values)
    },
    delete(table, key) {
      host.delete(table.name, mappedOf(table).keyOf(key))
    },
    receive(source, revision, apply) {
      if (!source || !Number.isSafeInteger(revision) || revision < 1) throw new Error('Expected a source and positive revision')
      let applied = false
      host.transaction(() => {
        const key = 'mofu-received:' + source
        if ((ctx.storage.kv.get<number>(key) ?? 0) >= revision) return
        ctx.storage.kv.put(key, revision)
        call(apply)
        applied = true
      })
      return applied
    },
    transaction: (writes) => host.transaction(writes),
    recheckAccess(identity) {
      copies?.noteIdentity(identity)
      host.recheck(identity)
    },
    broadcast: (event) => host.broadcast(event),
  }
  hosts.set(made, host)
  if (copies) taking.set(made, copies)
  return made
}

function membersOf(column: Members, manifest: Manifest) {
  const table = column.table
  const of = manifest.tables.find((t) => t.name === table) ?? fail(`\`memberOf\` names a column of "${table}", which is not synced`)
  // What follows a deleted row goes without a word of it.
  if (of.parent) fail(`\`memberOf\` names a column of "${table}", whose rows have a parent`)
  const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`
  const query = `select min(_mofu_arrival) as since from ${quoted(table)} where ${quoted(column.name)} = ?`
  return {
    access(ctx: DurableObjectState, identity: string) {
      const { since } = ctx.storage.sql.exec<{ since: number | null }>(query, identity).one()
      return since === null ? null : { access: 'write' as const, membership: String(since) }
    },
    *changed({ changes }: Entry) {
      for (const c of changes) {
        if (c.table !== table) continue
        if (c.kind === 'delete') yield c.row[column.name] as string
        if (c.kind === 'update' && column.name in c.was) yield c.was[column.name] as string
      }
    },
    /** Whoever came, went, or is another than they were. */
    *touched({ changes }: Entry) {
      for (const c of changes) {
        if (c.table !== table) continue
        yield c.row[column.name] as string
        if (c.kind === 'update' && column.name in c.was) yield c.was[column.name] as string
      }
    },
  }
}

/**
 * A Durable Object that is a sync actor. The app's class extends it, and says what it is in `mofu = actor(this.ctx, project, options)`. Where the
 * app has an alarm of its own, it calls `super.alarm()` first.
 */
export abstract class SyncActor<Env = unknown> extends DurableObject<Env> {
  protected abstract mofu: { transaction: unknown }
  override async fetch(request: Request): Promise<Response> {
    return hostOf(this.mofu).fetch(request)
  }
  override webSocketMessage(ws: WebSocket, message: ArrayBuffer | string): void | Promise<void> {
    return hostOf(this.mofu).webSocketMessage(ws, message)
  }
  override webSocketClose(ws: WebSocket): void {
    hostOf(this.mofu).webSocketClose(ws)
  }
  override webSocketError(ws: WebSocket): void {
    hostOf(this.mofu).webSocketClose(ws)
  }
  /** It does what is due of Mofu's and sets the alarm for what is next, where none is set or only a later one. It does not throw. */
  override async alarm(): Promise<void> {
    await hostOf(this.mofu).alarm()
  }
  /**
   * Tell of every row again, as at first. `projection()` asks for it. It returns at once: the telling is
   * the alarm's, goes on beside the sync however many rows there are, and is begun anew where it is asked for again.
   * Without `downstream` it does nothing.
   */
  republish(): void {
    hostOf(this.mofu).republish()
  }
  /** Called by `routeSync` before it passes the bytes of an attachment to the bucket or from it: whether this identity may, and where they are. */
  attachment(asked: Asked): Promise<Answered> {
    return hostOf(this.mofu).attachment(asked)
  }
  /** Internal RPC from the session directory. Only this login is stopped. */
  endSession(identity: string, id: string, until: number) {
    hostOf(this.mofu).endSession(identity, id, until)
  }
  /** Called by the actor at the other end of a copy, with what it has for this one. */
  copied(name: string, source: string, version: number, rows: Values[]): void {
    // One that ended holds nothing, and whoever sends to it is not kept waiting.
    if (hostOf(this.mofu).ended) return
    const copies = taking.get(this.mofu) ?? fail('This actor takes no copies')
    copies.take(name, source, version, rows)
  }
  /** How many times this actor has sent what it owed of its copies, since it woke: for a test. */
  get copiesSent(): number {
    return taking.get(this.mofu)?.sent ?? 0
  }
  /**
   * End this actor, for good. Every device is told that it is deleted, whatever is downstream is told that nothing is left,
   * and then what it stored is deleted but for the mark that it ended: so an actor of this name does not begin again.
   * It returns once the mark is stored; the rest is the alarm's, and is tried until it is done.
   */
  destroy(): void {
    hostOf(this.mofu).destroy()
  }
}

export { sql, countRows, countValues, countDistinct, sum, avg, min, max, type Expression } from '@mofu-sync/orm/select'
export type { Authenticate, Principal, Session, Target } from './session.ts'
