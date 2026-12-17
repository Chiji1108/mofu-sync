// Rows of one sync actor kept as rows of another's: a person's tasks, out of every workspace. A trial, and not yet a part of what
// Mofu promises. One `copy` says both ends, and each of the two actors is given it with the namespace of the other.
//
// The actor the rows are in notes whom it owes, in the transaction of each change, and afterwards sends each of those all that is
// theirs: the rows a column names them in, that they may be sent as a device of theirs would be. The other takes that in place of
// what it holds of this actor, and writes only what differs. So a row that is no longer theirs, for whatever reason, goes.

import { getTableColumns } from 'drizzle-orm'
import { getTableConfig, type SQLiteColumn, type SQLiteTable } from 'drizzle-orm/sqlite-core'
import type { Entry, Key, Value, Values } from './actor.ts'

type ColumnsOf<T extends SQLiteTable> = T['_']['columns']
/** The columns of `F` that hold what a column of `T` holds. */
type Holding<F extends SQLiteTable, T extends SQLiteTable, P extends keyof ColumnsOf<T>> = {
  [C in keyof ColumnsOf<F>]: ColumnsOf<F>[C]['_']['data'] extends ColumnsOf<T>[P]['_']['data'] ? ColumnsOf<F>[C] : never
}[keyof ColumnsOf<F>]

export type Copy = {
  readonly name: string
  readonly from: SQLiteTable
  readonly into: SQLiteTable
  /** In the names SQLite has: the column of `from` that names the actor, that of `into` that names where a row is from, and each column of `into` with the one it is of. */
  readonly actor: string
  readonly source: string
  readonly columns: readonly (readonly [to: string, from: string])[]
  /** For the actor at either end: the namespace of the one at the other. */
  with(actors: DurableObjectNamespace<any>): Bound
}
export type Bound = { copy: Copy; actors: DurableObjectNamespace<any> }

const fail = (what: string): never => {
  throw new Error(what)
}
const nameOf = (table: SQLiteTable) => getTableConfig(table).name
const keyOf = (table: SQLiteTable) => {
  const { primaryKeys, columns } = getTableConfig(table)
  return primaryKeys[0]?.columns.map((c) => c.name) ?? columns.filter((c) => c.primary).map((c) => c.name)
}

/**
 * Rows of `from` are kept as rows of `into`, in the actor that `actor` names: one row for each that names it. `source` is the column
 * of `into` that says which actor a row is from, and `columns` says each other column of `into` by the column of `from` it holds.
 * The key of `into` is `source` and the key of `from`, but for `actor`: so rows of two actors are never one.
 */
export function copy<F extends SQLiteTable, T extends SQLiteTable>(name: string, of: {
  from: F
  into: T
  actor: ColumnsOf<F>[keyof ColumnsOf<F>]
  source: ColumnsOf<T>[keyof ColumnsOf<T>]
  columns: { [P in keyof ColumnsOf<T>]?: Holding<F, T, P> }
}): Copy {
  const told = `the copy "${name}"`
  const own = (c: SQLiteColumn, table: SQLiteTable, what: string) => (c.table === table ? c : fail(`${told}: ${what} is a column of "${nameOf(c.table as SQLiteTable)}", and not of "${nameOf(table)}"`))
  const to = getTableColumns(of.into) as Record<string, SQLiteColumn>
  const by = own(of.actor, of.from, '`actor`')
  const source = own(of.source, of.into, '`source`')
  const columns = Object.entries(of.columns as Record<string, SQLiteColumn>).map(([property, from]) => {
    const into = to[property] ?? fail(`${told}: "${nameOf(of.into)}" has no column "${property}"`)
    own(from, of.from, `what "${property}" holds`)
    if (into === source) fail(`${told}: \`source\` is written by Mofu, and holds no column`)
    if (into.notNull && !from.notNull) fail(`${told}: "${property}" is never null, and "${from.name}" may be`)
    return [into.name, from.name] as const
  })
  const held = new Map(columns)
  for (const c of Object.values(to)) if (c !== source && c.notNull && !c.hasDefault && !held.has(c.name)) fail(`${told}: "${c.name}" of "${nameOf(of.into)}" is given no value`)
  // What tells two rows of `from` apart tells their copies apart, and the actor they are from tells apart those of two actors.
  const key = new Set(keyOf(of.into))
  // The column that names the actor is the same in every row it has, and tells none apart.
  const theirs = keyOf(of.from).filter((c) => c !== by.name)
  const kept = columns.filter(([, from]) => theirs.includes(from)).map(([into]) => into)
  if (!key.has(source.name) || kept.length !== theirs.length || key.size !== kept.length + 1 || kept.some((c) => !key.has(c))) {
    fail(`${told}: the key of "${nameOf(of.into)}" is \`source\` and the columns that hold the key of "${nameOf(of.from)}" but for \`actor\`, and nothing else`)
  }
  const made: Copy = { name, from: of.from, into: of.into, actor: by.name, source: source.name, columns, with: (actors) => ({ copy: made, actors }) }
  return made
}

type Sql = DurableObjectStorage['sql']
/** What the actor is asked for, to write the rows it takes as it writes any of the server's. */
type Writer = {
  transaction(body: () => void): void
  insert(table: string, values: Values): void
  update(table: string, key: Key, values: Values): void
  delete(table: string, key: Key): void
  readonly version: number
}
const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`
const VISIBLE = `case when _mofu_visibility is null then 1
  when json_type(_mofu_visibility, '$.include') is not null then exists (select 1 from json_each(_mofu_visibility, '$.include') where value = ?2)
  else not exists (select 1 from json_each(_mofu_visibility, '$.exclude') where value = ?2) end`
const same = (a: Value | ArrayBuffer, b: Value | ArrayBuffer) => {
  if (!(a instanceof ArrayBuffer) || !(b instanceof ArrayBuffer)) return a === b
  const [x, y] = [new Uint8Array(a), new Uint8Array(b)]
  return x.length === y.length && x.every((v, i) => v === y[i])
}
/** The actors named `name`, for a table: `copied` is theirs to be called by. */
type Taker = { copied(name: string, source: string, version: number, rows: Values[]): Promise<void> }

/** The copies of one actor: those it sends, and those it takes. */
export class Copies {
  private ctx: DurableObjectState
  private sends: Bound[]
  private takes: Bound[]
  private may: (identity: string) => boolean
  private writer: () => Writer
  private keys: (table: string) => readonly string[]
  private ready = false
  private sending?: Promise<boolean>
  /** How many times something was sent: for a test. */
  sent = 0

  constructor(ctx: DurableObjectState, of: { copies: Bound[]; synced: (table: SQLiteTable) => boolean; serverOnly: (table: SQLiteTable) => boolean; may: (identity: string) => boolean; writer: () => Writer; keys: (table: string) => readonly string[] }) {
    this.ctx = ctx
    this.may = of.may
    this.writer = of.writer
    this.keys = of.keys
    this.sends = of.copies.filter((b) => of.synced(b.copy.from))
    this.takes = of.copies.filter((b) => of.synced(b.copy.into))
    for (const { copy } of of.copies) {
      if (of.synced(copy.from) === of.synced(copy.into)) fail(`the copy "${copy.name}": one of "${nameOf(copy.from)}" and "${nameOf(copy.into)}" is a synced table of this actor, and the other is of another's`)
    }
    for (const { copy } of this.takes) {
      // A device that wrote one would be written over by the next that is taken.
      if (!of.serverOnly(copy.into)) fail(`the copy "${copy.name}": "${nameOf(copy.into)}" is written by the server alone, so \`write\` says \`'server'\` of it`)
      // No copy is made of a copy: so nothing goes round, and a row has one actor that it is true in.
      if (this.sends.some((s) => s.copy.from === copy.into)) fail(`the copy "${copy.name}": "${nameOf(copy.into)}" is a copy, and is not copied on`)
      if (this.takes.some((t) => t.copy !== copy && t.copy.into === copy.into)) fail(`the copy "${copy.name}": "${nameOf(copy.into)}" is the copy of another table already`)
    }
    if (new Set(of.copies.map((b) => b.copy.name)).size < of.copies.length) fail('two copies have one name')
  }

  private get sql(): Sql {
    const { sql } = this.ctx.storage
    if (!this.ready) {
      sql.exec('create table if not exists _mofu_copies_owed (copy text not null, actor text not null, version integer not null, primary key (copy, actor)) without rowid')
      sql.exec('create table if not exists _mofu_copies_taken (copy text not null, source text not null, version integer not null, primary key (copy, source)) without rowid')
      this.ready = true
    }
    return sql
  }

  /** Notes who is owed what they have of a copy as it is now. It is written with whatever made it so. */
  private owe(copy: Copy, actor: Value | undefined, version: number) {
    if (typeof actor !== 'string' || actor === '') return
    this.sql.exec('insert into _mofu_copies_owed values (?, ?, ?) on conflict do update set version = excluded.version', copy.name, actor, version)
  }
  /** In the transaction of a change: whoever a changed row names, or named until now, and whoever came to be let in or not. */
  note(entry: Entry, touched: Iterable<string> = []) {
    if (this.sends.length === 0) return
    for (const c of entry.changes) {
      for (const { copy } of this.sends) {
        if (c.table !== nameOf(copy.from)) continue
        this.owe(copy, c.row[copy.actor], entry.version)
        if (c.kind === 'update' && copy.actor in c.was) this.owe(copy, c.was[copy.actor], entry.version)
      }
    }
    for (const identity of touched) this.noteIdentity(identity, entry.version)
  }
  /** Whether someone may connect has changed: what they are sent may be all of it, or none. */
  noteIdentity(identity: string, version = this.writer().version) {
    for (const { copy } of this.sends) this.owe(copy, identity, version)
  }

  /**
   * Sends everyone owed what is theirs. One at a time, and whatever is noted meanwhile is sent with the next: so many changes in a
   * short time are few messages. Whether something is still owed, for the alarm to try again.
   */
  deliver(): Promise<boolean> {
    if (this.sends.length === 0) return Promise.resolve(false)
    return (this.sending ??= this.send().finally(() => (this.sending = undefined)))
  }
  private async send(): Promise<boolean> {
    const here = this.ctx.id.name ?? fail('an actor that sends copies has a name: it is reached by `getByName`')
    this.begin()
    const failed = new Set<string>()
    for (;;) {
      const owed = this.sql.exec<{ copy: string; actor: string; version: number }>('select copy, actor, version from _mofu_copies_owed').toArray().filter((o) => !failed.has(`${o.copy}\n${o.actor}`))
      if (owed.length === 0) return failed.size > 0
      for (const { copy: name, actor, version } of owed) {
        const bound = this.sends.find((s) => s.copy.name === name)
        // A copy the app has taken out: whoever had rows of it keeps them, as nothing says otherwise.
        if (!bound) {
          this.sql.exec('delete from _mofu_copies_owed where copy = ?', name)
          continue
        }
        try {
          await (bound.actors as unknown as { getByName(name: string): Taker }).getByName(actor).copied(name, here, version, this.rowsOf(bound.copy, actor))
          this.sent++
          this.sql.exec('delete from _mofu_copies_owed where copy = ? and actor = ? and version <= ?', name, actor, version)
        } catch (e) {
          console.error(e)
          failed.add(`${name}\n${actor}`)
        }
      }
    }
  }
  /** Where a copy is new to this actor, or is of other columns than it was, everyone it names is owed it. */
  private begin() {
    const { kv } = this.ctx.storage
    const known = kv.get<Record<string, string>>('mofu-copies') ?? {}
    const now = Object.fromEntries(this.sends.map(({ copy }) => [copy.name, JSON.stringify([nameOf(copy.from), nameOf(copy.into), copy.actor, copy.source, copy.columns])]))
    const { version } = this.writer()
    for (const { copy } of this.sends) {
      if (known[copy.name] === now[copy.name]) continue
      const by = quoted(copy.actor)
      this.sql.exec(`insert into _mofu_copies_owed select ?, ${by}, ? from ${quoted(nameOf(copy.from))} where typeof(${by}) = 'text' and ${by} <> '' group by ${by} on conflict do update set version = excluded.version`, copy.name, version)
    }
    if (JSON.stringify(known) !== JSON.stringify(now)) kv.put('mofu-copies', now)
  }
  /** What an actor is sent of a copy: the rows that name it and that an identity of its name may be sent, where that one may connect at all. */
  private rowsOf(copy: Copy, actor: string): Values[] {
    if (!this.may(actor)) return []
    const columns = copy.columns.map(([to, from]) => `${quoted(from)} as ${quoted(to)}`).join(', ')
    return this.sql.exec<Values>(`select ${columns} from ${quoted(nameOf(copy.from))} where ${quoted(copy.actor)} = ?1 and ${VISIBLE}`, actor, actor).toArray()
  }

  /** What another actor has of a copy for this one takes the place of what is held of that actor. An older one than was taken is left. */
  take(name: string, source: string, version: number, rows: Values[]) {
    const { copy } = this.takes.find((t) => t.copy.name === name) ?? fail(`this actor takes no copy "${name}"`)
    const table = nameOf(copy.into)
    const key = this.keys(table)
    const [taken] = this.sql.exec<{ version: number }>('select version from _mofu_copies_taken where copy = ? and source = ?', name, source).toArray()
    if (taken && version < taken.version) return
    const columns = copy.columns.map(([to]) => to)
    const writer = this.writer()
    const keyOf = (row: Values): Key => key.map((c) => row[c]!)
    writer.transaction(() => {
      const held = new Map(this.sql.exec<Values>(`select ${[copy.source, ...columns].map(quoted).join(', ')} from ${quoted(table)} where ${quoted(copy.source)} = ?`, source).toArray().map((r) => [JSON.stringify(keyOf(r)), r]))
      for (const sent of rows) {
        const row = { ...sent, [copy.source]: source }
        const k = JSON.stringify(keyOf(row))
        const was = held.get(k)
        held.delete(k)
        if (!was) {
          writer.insert(table, row)
          continue
        }
        const differs = Object.fromEntries(columns.filter((c) => !key.includes(c) && !same(was[c]!, row[c]!)).map((c) => [c, row[c]!]))
        if (Object.keys(differs).length > 0) writer.update(table, keyOf(row), differs)
      }
      for (const gone of held.values()) writer.delete(table, keyOf(gone))
      this.sql.exec('insert into _mofu_copies_taken values (?, ?, ?) on conflict do update set version = excluded.version', name, source, version)
    })
  }
}
