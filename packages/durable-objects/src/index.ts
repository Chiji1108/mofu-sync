// What an app's server is written with: a sync actor as a class of the app's own, its tables as Drizzle declares them. Under it is
// the actor as a Durable Object (actor.ts), which knows names and what SQLite holds; here a row is what Drizzle says it is.

import { DurableObject } from 'cloudflare:workers'
import { getTableColumns, is, sql, SQL, type InferInsertModel, type InferSelectModel } from 'drizzle-orm'
import { drizzle, type DrizzleSqliteDODatabase } from 'drizzle-orm/durable-sqlite'
import { getTableConfig, type SQLiteColumn, type SQLiteTable } from 'drizzle-orm/sqlite-core'
import { breaks, digest, type Manifest } from '@mofu-sync/definition'
import { fromBase64, toBase64 } from '@mofu-sync/definition/merge'
import { Rejected, type Bound, type Defined, type Resolution, type Schema } from '@mofu-sync/drizzle'
import { file, type Answered, type Asked } from './files.ts'
import { credentials, SyncActor as Host, toActor, type Entry, type Key, type Stream, type Value, type Values } from './actor.ts'
import { Copies } from './copy.ts'

import { call } from '@mofu-sync/server'
export { NotApplied } from '@mofu-sync/server'
export { credentials }

export { reject, type Rejected, type Schema } from '@mofu-sync/drizzle'
export { custom, type Merged, type Payload } from '@mofu-sync/definition/merge'
export type { Definition, Manifest } from '@mofu-sync/definition'


export type Row<T extends SQLiteTable> = InferSelectModel<T>
type Col<T extends SQLiteTable> = keyof Row<T> & string
/** Columns that may be counters: numbers that are never null. */
type CounterCol<T extends SQLiteTable> = { [C in Col<T>]: Row<T>[C] extends number ? C : never }[Col<T>]

// ------------------------------------------------------------ database

/**
 * The sync actor's own database: for reading anything, and for writing the tables that are not synced. One that is synced is
 * written with `this.mofu`, or no device would hear of it. `K` names those that are.
 */
export type Db<S extends Schema, K extends keyof S = never> = Pick<DrizzleSqliteDODatabase<S>, 'select' | 'selectDistinct' | 'query'> & {
  insert<T extends SQLiteTable>(table: Own<T, S, K>): ReturnType<typeof insertOf<T>>
  update<T extends SQLiteTable>(table: Own<T, S, K>): ReturnType<typeof updateOf<T>>
  delete<T extends SQLiteTable>(table: Own<T, S, K>): ReturnType<typeof deleteOf<T>>
}
type Own<T, S, K extends keyof S> = T extends S[K] ? { 'this table is synced': 'write it with this.mofu' } : T
declare const whole: DrizzleSqliteDODatabase<Schema>
declare function insertOf<T extends SQLiteTable>(table: T): ReturnType<typeof whole.insert<T>>
declare function updateOf<T extends SQLiteTable>(table: T): ReturnType<typeof whole.update<T>>
declare function deleteOf<T extends SQLiteTable>(table: T): ReturnType<typeof whole.delete<T>>

// ------------------------------------------------- what only it decides

/** What an identity may do, or null for nothing. */
export type Access = 'read' | 'write' | null

class Members {
  readonly column: SQLiteColumn
  constructor(column: SQLiteColumn) {
    this.column = column
  }
}
export type { Members }
/**
 * Whoever has a row in this table may connect and write, for as long as it is there. The table is a synced one, and the column
 * holds an identity. A row deleted ends that person's connections, before anything more is sent to them. One
 * who is let in again by a new row is a new member: what their device had not sent is handed back to the app there, and not sent.
 */
export const memberOf = <C extends SQLiteColumn & { _: { data: string } }>(identity: C): Members => new Members(identity)

/** One change of a device's, as the app's check is given it: each column's writes have been resolved. */
export type Write<T extends SQLiteTable> = {
  /** Who is writing: the socket's identity. */
  identity: string
  /** The row as the actor holds it now. Null for an insert, unless it meets a row another device made. */
  before: Row<T> | null
  /** The row as it would be once written. Null for a delete. */
  after: Row<T> | null
  /** What the device sent of the columns that would change: what it set or merged in, and how much it added to each counter. */
  changed: { values: Partial<Row<T>>; added: Partial<Record<CounterCol<T>, number>> }
}

/** Whom a row is sent to, said where it is made: everyone but some, or some only. With neither, everyone. */
export type Visibility = { hiddenFrom?: string[]; visibleTo?: undefined } | { visibleTo: string[]; hiddenFrom?: undefined }

/**
 * What a check answers. Nothing accepts the change as it is. `values` sets
 * columns the change carries; of a column it does not carry, it is passed over. A row's visibility is said only where the
 * row is made. The writer must be among those the row is sent to: a check that
 * leaves the writer out is refused, and Mofu does not add them.
 */
export type Answer<T extends SQLiteTable> = void | Rejected | ({ values?: Partial<Row<T>> } & Visibility)

/** What `mofu()` is given in a Durable Object. */
export type Options<S extends Schema, K extends keyof S> = {
  /** What this actor and its devices agree on: the tables that are synced, and how. */
  definition: Defined<S, K>
  /** Manifests of earlier builds of the app that may still connect. A device on any other is told to update. */
  alsoAccept?: Manifest[]
  /** The app's own migrations, run before the actor takes anything. */
  migrate?(db: DrizzleSqliteDODatabase<S>): Promise<void>
  /**
   * Who may connect, and who may write: the rows of a table of members, or a function of the app's. The function is asked when a
   * device connects, before anything it says is acted on, when the actor starts, of whoever stayed connected, and at `recheckAccess`.
   */
  connect: Members | ((identity: string, db: Db<S, K>) => Access)
  /**
   * Who may write each synced table. Every one of them is named. `anyone` is whoever may write to the actor; `server` is no
   * device; a function is the app's check on each change, in the transaction that would apply it.
   */
  write: { [T in K]: 'anyone' | 'server' | ((write: Write<S[T]>, db: Db<S, K>) => Answer<S[T]>) }
  /**
   * What devices relay through this actor and it does not store. Nothing
   * accepts; `hiddenFrom` names who is not sent it. Left out, any identity
   * that may connect may say anything to all the others.
   */
  relay?: {
    presence?(identity: string, value: unknown, db: Db<S, K>): void | Rejected | { hiddenFrom: string[] }
    broadcast?(identity: string, event: unknown, db: Db<S, K>): void | Rejected | { hiddenFrom: string[] }
  }
  /**
   * Called as the last part of every transaction that changed synced tables, the
   * app's own writes and those of devices alike; several times where it
   * changed more than 1 MB. What it writes to the actor's database is
   * kept with the change. Where it throws, that is undone and the change stands:
   * what it was to be told is kept in the event log, and it is called again later, in order,
   * each time in a transaction of its own. The devices hear once the transaction has
   * committed. What it begins outside the actor is the app's to make sure of. It is given the actor's `mofu` too, for what is
   * written apart from the actor's class. `late` says that it is called again for a change it threw on, or for one behind such a
   * change: the rows may by then be other than the change left them.
   */
  onChange?(changes: { version: number; late: boolean; changes: RowChange<S, K>[] }, mofu: Mofu<S, K>): void | undefined
  /**
   * What else is told of each change, as `onChange` is and before it, and writes tables of its own for it: rows worked out from
   * other rows. Each says the tables it writes, and `write` says `'server'` of every one of them, or the actor does not start: a device
   * that wrote one would be written over.
   */
  writers?: Writer<S, K>[]
  /**
   * The bucket the bytes of attachments are kept in, and the largest one taken, in bytes. The Worker writes to it and reads from
   * it, by `routeSync`, and no one else needs to: it has no public address, no CORS rules and no API token. Left out, the actor
   * takes no attachment, and a reference in a row is refused.
   */
  attachments?: { bucket: R2Bucket; maxBytes: number }
  /**
   * A stream the actor's rows are told to, for whatever is to follow them outside it. Left out, the actor needs nothing but
   * itself. `tables` names those that are told, each whole or without some columns: large ones, or ones nobody
   * outside is to see. A table that has a parent is named with it. Where an actor starts with another choice than
   * before, it tells everything again. What is told is what rows have come to, not each change. Where the stream
   * cannot be reached nothing is kept for it, and the rows are told as they are once it can.
   */
  downstream?: { stream: Stream; tables: { [T in K]?: true | { without: Col<S[T]>[] } } }
  /**
   * A trial. The copies this actor is an end of, each with the namespace of the actors at its other end: `assigned.with(env.PEOPLE)`.
   * The actor the rows are in sends each actor a row names the rows that are its, as a device of that name would be sent them; the
   * other keeps them in a table only the server writes.
   */
  copies?: Bound[]
}

/** Something that is told of each change and writes tables of its own for it. */
export type Writer<S extends Schema, K extends keyof S> = {
  tables: SQLiteTable[]
  onChange(changes: { version: number; late: boolean; changes: RowChange<S, K>[] }, mofu: Mofu<S, K>): void | undefined
}

/** One row as it changed: the whole row; and for an update what the columns that were set held before. */
export type RowChange<S extends Schema, K extends keyof S> = {
  [T in K]:
    | { table: T; kind: 'insert'; row: Row<S[T]> }
    | { table: T; kind: 'update'; row: Row<S[T]>; was: Partial<Row<S[T]>> }
    | { table: T; kind: 'delete'; row: Row<S[T]> }
}[K]

/**
 * What one transaction changed, or a part of one that changed more than 1 MB, of the actor this definition is of (`typeof workspace`).
 * Versions are one actor's, and say nothing beside another's.
 */
export type Changes<D> = D extends Defined<infer S, infer K> ? { version: number; late: boolean; changes: RowChange<S, K>[] } : never

// --------------------------------------------------------------- actor

class Amount {
  readonly amount: number
  constructor(amount: number) {
    this.amount = amount
  }
}
/** Of a counter in an `update` of the server's own: add to it, whatever it holds. */
export const add = (amount: number): Amount => new Amount(amount)

/** What `mofu()` gives back in a Durable Object. */
export type Mofu<S extends Schema, K extends keyof S> = {
  db: Db<S, K>
  /**
   * The app's own writes. Each is given a version and relayed like a device's.
   * No check is asked, so whom a new row is sent to is said here: nothing said,
   * it is everyone.
   */
  insert<T extends S[K]>(table: T, row: InferInsertModel<T>, visibility?: Visibility): void
  /** Set columns of a row, named by its key's columns, and add to its counters (`add(1)`). Into a document, what is given is merged. */
  update<T extends S[K]>(table: T, key: Partial<Row<T>>, values: { [C in Col<T>]?: Row<T>[C] | (Row<T>[C] extends number ? Amount : never) }): void
  /**
   * Begin columns of a row again: each holds the value given, and a write a device made before this
   * no longer reaches it, whatever the column's strategy.
   */
  reset<T extends S[K]>(table: T, key: Partial<Row<T>>, values: Partial<Row<T>>): void
  /** Delete a row, named by its key's columns. */
  delete<T extends S[K]>(table: T, key: Partial<Row<T>>): void
  /**
   * Several writes of the app's as one transaction: where `writes` throws, none is
   * kept. It is synchronous. An async function is refused by the type, and where
   * one is given all the same this throws and does not begin it. One that only gives back
   * a promise is undone, but what it began goes on, outside the transaction. One inside another is a
   * part of it, and is kept or not as the outer one is.
   */
  transaction(writes: () => void | undefined): void
  /**
   * Say that what an identity may do has changed, where `connect` is a function. It is asked again for each of their connections, and one
   * that may not stay is told so and closed. Said in the transaction that makes the change, it is done where that commits and only
   * there, before anything more is sent. `memberOf` needs none of it.
   */
  recheckAccess(identity: string): void
  /** Say something once to whoever is connected now. It is not stored. Said in a transaction, it is said where that commits and only there. */
  broadcast(event: unknown): void
}

const sqlNameOf = (table: SQLiteTable) => getTableConfig(table).name
const visibilityOf = ({ hiddenFrom, visibleTo }: Visibility) => ({ exclude: hiddenFrom, include: visibleTo })
/** How long a delete is remembered: a device away for longer is sent the actor whole. */
const RETENTION = 90 * 24 * 60 * 60 * 1000

/** One synced table, between what the app has of a row, by Drizzle, and what the actor has of it: names and values of SQLite's. */
class Mapped {
  readonly table: SQLiteTable
  /** What the schema calls it, and what the database does. */
  readonly property: string
  readonly name: string
  private columns: [property: string, column: SQLiteColumn][]
  private key: readonly string[]
  constructor(property: string, table: SQLiteTable, key: readonly string[]) {
    this.property = property
    this.table = table
    this.name = sqlNameOf(table)
    this.columns = Object.entries(getTableColumns(table))
    this.key = key
  }
  /** A row as the app has it. A column an older device did not know of is null, until the table's default is there. */
  row(values: Values) {
    return Object.fromEntries(this.columns.map(([p, c]) => [p, toApp(c, values[c.name] ?? null)]))
  }
  /** Some columns of one. */
  some(values: Values) {
    return Object.fromEntries(this.columns.filter(([, c]) => c.name in values).map(([p, c]) => [p, toApp(c, values[c.name]!)]))
  }
  values(row: object, what: string): Values {
    const of = new Map(this.columns)
    return Object.fromEntries(Object.entries(row).filter(([, v]) => v !== undefined).map(([p, v]) => {
      const column = of.get(p)
      if (!column) throw new Error(`${what} of "${this.name}" names "${p}", which is none of its columns`)
      return [column.name, toDriver(column, v)]
    }))
  }
  keyOf(row: object, what: string): Key {
    const values = this.values(row, what)
    const names = Object.keys(values)
    if (names.length !== this.key.length || !this.key.every((c) => c in values)) throw new Error(`${what} of "${this.name}" names a row by its key: ${this.key.join(', ')}`)
    return this.key.map((c) => values[c]!)
  }
  /** What Drizzle puts where nothing is said: a default made in code. One of the table's own SQLite puts there. */
  made(row: object): object {
    return { ...Object.fromEntries(this.columns.flatMap(([p, c]) => {
      const { default: value, defaultFn, onUpdateFn } = c
      if (value !== undefined) return is(value, SQL) ? [] : [[p, value]]
      const make = defaultFn ?? onUpdateFn
      return make ? [[p, make()]] : []
    })), ...some(row) }
  }
  touched(values: object): object {
    return { ...Object.fromEntries(this.columns.flatMap(([p, c]) => (c.onUpdateFn ? [[p, c.onUpdateFn()]] : []))), ...some(values) }
  }
}
const some = (row: object) => Object.fromEntries(Object.entries(row).filter(([, v]) => v !== undefined))
const isBlob = (column: SQLiteColumn) => column.getSQLType() === 'blob'
function toApp(column: SQLiteColumn, value: Value): unknown {
  if (value === null) return null
  if (!isBlob(column)) return column.mapFromDriverValue(value)
  const bytes = fromBase64(value as string)
  // Drizzle makes a Buffer of them, which not every Worker has.
  return typeof Buffer === 'undefined' ? bytes : column.mapFromDriverValue(bytes)
}
function toDriver(column: SQLiteColumn, value: unknown): Value {
  if (value === null) return null
  if (is(value, SQL)) throw new Error(`"${column.name}" is given a value and not SQL: the devices are sent what it is`)
  const stored = column.mapToDriverValue(value)
  return isBlob(column) ? toBase64(stored as Uint8Array) : (stored as Value)
}

/** The actor behind what `mofu()` gave. */
const hosts = new WeakMap<object, Host>()
const taking = new WeakMap<object, Copies>()
const hostOf = (mofu: object): Host => hosts.get(mofu) ?? fail('`mofu` of a SyncActor is what `mofu(this.ctx, …)` gives')
const fail = (what: string): never => {
  throw new Error(what)
}

/** Makes this Durable Object a sync actor. It is called once, where the app's class says `mofu = mofu(this.ctx, …)`. */
export function mofu<S extends Schema, K extends keyof S>(ctx: DurableObjectState, options: Options<S, K>): Mofu<S, K> {
  const { definition, connect, relay, onChange } = options
  const { manifest } = definition

  const tables = new Map<string, Mapped>()
  for (const [property, table] of Object.entries(definition.schema)) {
    const of = manifest.tables.find((t) => t.name === sqlNameOf(table))
    if (of) tables.set(of.name, new Mapped(property, table, of.key))
  }
  const writes = options.write as Record<string, 'anyone' | 'server' | ((write: Write<SQLiteTable>, db: Db<S, K>) => Answer<SQLiteTable>)>
  for (const { property } of tables.values()) if (!Object.hasOwn(writes, property) || !writes[property]) fail(`\`write\` does not say who may write "${property}"`)
  const mappedOf = (table: SQLiteTable): Mapped => {
    const mapped = tables.get(sqlNameOf(table))
    return mapped ?? fail(`"${sqlNameOf(table)}" is not synced: it is written with \`db\``)
  }

  // A column an older build lacks may be one the table has a default for, which a manifest does not say.
  const taken = new Set([definition.digest])
  for (const older of options.alsoAccept ?? []) {
    const had = (table: string, column: string) => older.tables.find((t) => t.name === table)?.columns.some((c) => c.name === column)
    const hasDefault = (table: string, column: string) => getTableConfig(tables.get(table)!.table).columns.find((c) => c.name === column)!.hasDefault
    const eased = { ...manifest, tables: manifest.tables.map((t) => ({ ...t, columns: t.columns.map((c) => ({ ...c, nullable: c.nullable || (!had(t.name, c.name) && hasDefault(t.name, c.name)) })) })) }
    const not = breaks(older, eased)
    if (not.length > 0) fail(`a manifest of \`alsoAccept\` (${digest(older)}) differs from this one by more than tables, and columns that may be null or have a default: ${not.join('; ')}`)
    taken.add(digest(older))
  }

  const whole = drizzle(ctx.storage, { schema: definition.schema })
  const own = <T extends SQLiteTable>(table: T) => (tables.has(sqlNameOf(table)) ? fail(`"${sqlNameOf(table)}" is synced: it is written with \`this.mofu\``) : table)
  const db = {
    select: whole.select.bind(whole),
    selectDistinct: whole.selectDistinct.bind(whole),
    query: whole.query,
    insert: (table: SQLiteTable) => whole.insert(own(table)),
    update: (table: SQLiteTable) => whole.update(own(table)),
    delete: (table: SQLiteTable) => whole.delete(own(table)),
  } as unknown as Db<S, K>

  const resolutions = Object.fromEntries(Object.entries(definition.resolutions).map(([table, columns]) => {
    const { columns: theirs } = getTableConfig(tables.get(table)!.table)
    return [table, Object.fromEntries(Object.entries(columns).map(([name, resolution]) => [name, resolving(theirs.find((c) => c.name === name)!, resolution)]))]
  }))

  /** What is told downstream, by the names SQLite has for the tables and columns. */
  const telling = (of: Record<string, true | { without: string[] } | undefined>) => Object.fromEntries(Object.entries(of).filter(([, said]) => said).map(([property, said]) => {
    const mapped = [...tables.values()].find((t) => t.property === property) ?? fail(`\`downstream\` names "${property}", which is not a synced table`)
    const columns = getTableColumns(mapped.table) as Record<string, SQLiteColumn>
    const named = (c: string) => (columns[c] ?? fail(`\`downstream\` leaves out "${c}" of "${property}", which has no such column`)).name
    return [sqlNameOf(mapped.table), said === true ? true : { without: said!.without.map(named) }] as const
  }))

  const members = connect instanceof Members ? membersOf(connect.column, manifest) : undefined
  const asked = (check: ((identity: string, what: unknown, db: Db<S, K>) => void | Rejected | { hiddenFrom: string[] }) | undefined) =>
    check && ((identity: string, what: unknown) => {
      const answer = check(identity, what, db)
      return answer instanceof Rejected || !answer ? answer : { exclude: answer.hiddenFrom }
    })

  const writers = options.writers ?? []
  const written = new Set<SQLiteTable>()
  for (const writer of writers) for (const table of writer.tables) {
    if (writes[mappedOf(table).property] !== 'server') fail(`"${sqlNameOf(table)}" is written by one of \`writers\`, and by the server alone: \`write\` says \`'server'\` of it`)
    // Each would delete the rows of the other, as rows that are not its own.
    if (written.has(table)) fail(`"${sqlNameOf(table)}" is written by two of \`writers\`: a table is one writer's`)
    if (options.copies?.some((c) => c.copy.into === table)) fail(`"${sqlNameOf(table)}" is written by one of \`writers\`, and is the copy of another actor's table: it is one or the other`)
    written.add(table)
  }

  const copies = options.copies?.length ? new Copies(ctx, {
    copies: options.copies,
    synced: (table) => [...tables.values()].some((t) => t.table === table),
    follows: (table) => manifest.tables.some((t) => t.name === sqlNameOf(table) && t.parent !== undefined),
    serverOnly: (table) => writes[mappedOf(table).property] === 'server',
    may: (identity) => (members ? members.access(ctx, identity) : (connect as Exclude<typeof connect, Members>)(identity, db)) != null,
    writer: () => host,
    keys: (table) => manifest.tables.find((t) => t.name === table)!.key,
  }) : undefined

  const host: Host = new Host(ctx, {
    manifest,
    downstream: options.downstream && { stream: options.downstream.stream, tables: telling(options.downstream.tables) },
    attachments: options.attachments,
    deliver: copies && (() => copies.deliver()),
    ending: copies && (() => copies.end()),
    resolutions,
    formats: definition.formats,
    tombstoneRetention: RETENTION,
    takes: (contract) => taken.has(contract),
    migrate: options.migrate && (() => options.migrate!(whole)),
    connect: members ? (identity) => members.access(ctx, identity) : (identity) => (connect as Exclude<typeof connect, Members>)(identity, db),
    // Whoever is a member no longer is looked at again, where what ended it is kept.
    within: (members || copies) && ((entry) => {
      for (const who of members?.changed(entry) ?? []) host.recheck(who)
      copies?.note(entry, members?.touched(entry))
    }),
    check({ table, identity, before, after, changed }) {
      const of = tables.get(table)!
      const may = writes[of.property]!
      if (may === 'anyone') return
      if (may === 'server') return new Rejected('only the server writes this')
      const answer = may({
        identity, before: before && of.row(before), after: after && of.row(after),
        changed: { values: of.some(changed.values), added: of.some(changed.added) },
      } as Write<SQLiteTable>, db)
      if (!answer || answer instanceof Rejected) return answer
      return { values: answer.values && of.values(answer.values, 'the check'), ...visibilityOf(answer) }
    },
    relay: { presence: asked(relay?.presence?.bind(relay)), broadcast: asked(relay?.broadcast?.bind(relay)) },
    changed: (onChange || writers.length > 0 ? ({ version, changes, late }) => {
      const told = {
        version,
        late: late ?? false,
        changes: changes.map((c) => {
          const of = tables.get(c.table)!
          return { table: of.property, kind: c.kind, row: of.row(c.row), ...(c.kind === 'update' && { was: of.some(c.was) }) }
        }) as unknown as RowChange<S, K>[],
      }
      // Each is called as what runs in a transaction is: one that is asynchronous is refused, and what it gives back is looked at.
      for (const writer of writers) call(writer.onChange.bind(writer), told, made)
      if (onChange) call(onChange.bind(options), told, made)
    } : undefined),
  })

  const made: Mofu<S, K> = {
    db,
    insert(table, row, visibility = {}) {
      const of = mappedOf(table)
      host.insert(of.name, of.values(of.made(row), 'an insert'), visibilityOf(visibility))
    },
    update(table, key, values) {
      const of = mappedOf(table)
      const all = Object.entries(of.touched(values))
      const added = of.values(Object.fromEntries(all.flatMap(([p, v]) => (v instanceof Amount ? [[p, v.amount]] : []))), 'an update')
      host.update(of.name, of.keyOf(key, 'an update'), of.values(Object.fromEntries(all.filter(([, v]) => !(v instanceof Amount))), 'an update'), added as Record<string, number>)
    },
    reset(table, key, values) {
      const of = mappedOf(table)
      host.restartColumns(of.name, of.keyOf(key, 'a reset'), of.values(values, 'a reset'))
    },
    delete(table, key) {
      const of = mappedOf(table)
      host.delete(of.name, of.keyOf(key, 'a delete'))
    },
    transaction: (writes) => host.transaction(writes),
    recheckAccess: (identity) => {
      copies?.noteIdentity(identity)
      host.recheck(identity)
    },
    broadcast: (event) => host.broadcast(event),
  }
  hosts.set(made, host)
  if (copies) taking.set(made, copies)
  return made
}

/** A resolution is written for what the app has in the column, and asked of what SQLite holds. */
function resolving(column: SQLiteColumn, resolution: Resolution) {
  // No function of two values: the core keeps the times it is judged by.
  if (resolution === 'latestEdit') return resolution
  return ({ current, incoming, conflict }: { current: Value; incoming: Value; conflict: boolean }) => {
    const held = resolution({ current: toApp(column, current), incoming: toApp(column, incoming), conflict })
    return held instanceof Rejected ? held : toDriver(column, held)
  }
}

function membersOf(column: SQLiteColumn, manifest: Manifest) {
  const table = sqlNameOf(column.table as SQLiteTable)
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
 * A Durable Object that is a sync actor. The app's class extends it, and says what it is in `mofu = mofu(this.ctx, …)`. Where the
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
  /** Called by the actor at the other end of a copy, with what it has for this one. A trial. */
  copied(name: string, source: string, version: number, rows: Values[]): void {
    // One that ended holds nothing, and whoever sends to it is not kept waiting.
    if (hostOf(this.mofu).ended) return
    ;(taking.get(this.mofu) ?? fail('this actor takes no copies')).take(name, source, version, rows)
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

const syncedOnly = (table: SQLiteTable, column: string) =>
  (table as unknown as Record<symbol, unknown>)[Symbol.for('mofu:sync')] ? sql`${table}.${sql.identifier(column)}` : fail(`"${sqlNameOf(table)}" is not synced`)

/**
 * The order in which rows reached the actor, for a query of the app's: to
 * select, to order by, or to compare. Each row of a synced table has a number
 * of its own, greater than that of every row before it, and keeps it. The
 * numbers are not consecutive, so rows are counted and not subtracted. It is
 * for reading, and for tables that are synced.
 */
export function arrival(table: SQLiteTable): SQL<number> {
  return sql<number>`${syncedOnly(table, '_mofu_arrival')}`
}

/**
 * Whether a row is one the actor sends to this identity, for a query of the
 * app's: it is for everyone, or the check that let it in did not leave the identity
 * out. Of a row that has a parent, the parent must be too. It is what
 * decides what a device is sent, and it never changes for a row. It says
 * nothing of whether the identity may connect to the actor, which the app asks
 * itself, nor of whether a device holds the row now. For tables that are synced.
 */
export function isVisibleTo(table: SQLiteTable, identity: string): SQL<boolean> {
  const of = syncedOnly(table, '_mofu_visibility')
  const named = (list: string) => sql`exists (select 1 from json_each(${of}, ${sql.raw(`'$.${list}'`)}) where value = ${identity})`
  return sql`case when ${of} is null then 1 when json_type(${of}, '$.include') is not null then ${named('include')} else not ${named('exclude')} end`.mapWith(Boolean)
}

/**
 * Whether a row is one the actor sends to everyone who may connect: no check left anyone out of it, nor out of a row it has as its
 * parent. For a query of the app's that works something out for all of them from many rows, which is then no more than each may know.
 */
export function isVisibleToEveryone(table: SQLiteTable): SQL<boolean> {
  return sql`${syncedOnly(table, '_mofu_visibility')} is null`.mapWith(Boolean)
}

/**
 * Whom a row is sent to, as it was said where the row was made, for a query of the app's: nothing, where it is everyone. Of a row
 * that has a parent, it is what both say.
 */
export function visibility(table: SQLiteTable): SQL<Visibility | undefined> {
  return sql`${syncedOnly(table, '_mofu_visibility')}`.mapWith((held: string | null) => {
    if (held === null) return undefined
    const { include, exclude } = JSON.parse(held) as { include?: string[]; exclude?: string[] }
    return include ? { visibleTo: include } : { hiddenFrom: exclude ?? [] }
  })
}

// -------------------------------------------------------------- worker

/**
 * Send a device's request on to its sync actor, and tell the actor who is
 * asking. The address ends in `/<kind>/<id>`, as `server` of the client has it begin: `/sync/workspace/3f9c`.
 *
 * A request for an attachment is answered here, in the Worker: the actor
 * says whether this identity may, and the bytes go between the device and
 * `bucket` without passing through the actor.
 */
/** The parts of an address as they were written. None, where one is not an address's: it names nothing. */
const decoded = (parts: string[]): string[] | undefined => {
  try {
    return parts.map(decodeURIComponent)
  } catch {
    return undefined
  }
}

export async function routeSync(
  request: Request,
  to: {
    /** The namespace of each kind of actor, by the name its definition has. */
    actors: Record<string, DurableObjectNamespace<any>>
    /** Who is asking, from whatever sign-in the app has, which reads the request by `credentials`. Null where nobody is signed in: the device is told so, and the actor is not woken. */
    identity: string | null
    /** The bucket the actors were given. */
    bucket?: R2Bucket
    /** Sites but this one whose pages may connect. A page of any other is refused. */
    origins?: string[]
  },
): Promise<Response> {
  const { origin, pathname } = new URL(request.url)
  const segments = pathname.split('/')
  // An attachment's address is its actor's, then `attachments` and its id; a part's has its upload and its number after that.
  const actorAt = (after: number) => {
    const [kind, id, ...path] = decoded(segments.slice(-2 - after)) ?? []
    return kind && id && Object.hasOwn(to.actors, kind) && (after === 0 || path[0] === 'attachments') ? { actor: (to.actors[kind] as DurableObjectNamespace).getByName(id), path: path.slice(1) } : undefined
  }
  const socket = request.headers.get('upgrade') === 'websocket'
  const found = (!socket && actorAt(request.method === 'PUT' ? 4 : request.method === 'POST' ? 3 : 2)) || actorAt(0)
  if (!found) return new Response('there is no such sync actor', { status: 404 })
  const from = request.headers.get('origin')
  if (from !== null && from !== origin && !to.origins?.includes(from)) return new Response('a page of another site', { status: 403 })
  if (found.path.length === 0) return toActor(request, { actor: found.actor, identity: to.identity })
  if (!to.bucket) return new Response('this app takes no attachments', { status: 404 })
  return file(request, { actor: found.actor as unknown as { attachment(asked: Asked): Promise<Answered> }, bucket: to.bucket, identity: to.identity }, found.path)
}

export type { Stream }
