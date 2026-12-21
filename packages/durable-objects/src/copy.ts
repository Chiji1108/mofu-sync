// Delivery uses a transactional outbox and replaces each recipient's snapshot.
// Retries have a durable revision independent of row versions. In particular,
// changing an ACL or ending an actor can retract rows without editing them.
import { toBase64 } from '@mofu-sync/definition/merge'
import type { AnyTable, Bound, Copy } from '@mofu-sync/orm/table'
import { ENDED, type Entry, type Key, type Value, type Values } from './actor.ts'

const fail = (what: string): never => {
  throw new Error(what)
}
const nameOf = (table: AnyTable) => table.name

type Sql = DurableObjectStorage['sql']
/** What the actor is asked for, to write the rows it takes as it writes any of the server's. */
type Writer = {
  transaction(body: () => void): void
  insert(table: string, values: Values): void
  update(table: string, key: Key, values: Values): void
  delete(table: string, key: Key): void
}
const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`
const VISIBLE = `case when _mofu_visibility is null then 1
  when json_type(_mofu_visibility, '$.include') is not null then exists (select 1 from json_each(_mofu_visibility, '$.include') where value = ?2)
  else not exists (select 1 from json_each(_mofu_visibility, '$.exclude') where value = ?2) end`
const wire = (value: Value | ArrayBuffer) => (value instanceof ArrayBuffer ? toBase64(value) : value)
// New recipients join the queue at the current time. Keep a waiting
// recipient's place, including a retry that's now due. A new revision
// can bring a future retry forward when access has been revoked.
const supersede = 'on conflict do update set version=excluded.version, due=min(due,excluded.due), attempts=0'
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
  private sending?: Promise<void>
  /** How many times something was sent: for a test. */
  sent = 0

  constructor(
    ctx: DurableObjectState,
    of: {
      copies: Bound[]
      synced: (table: AnyTable) => boolean
      follows: (table: AnyTable) => boolean
      serverOnly: (table: AnyTable) => boolean
      may: (identity: string) => boolean
      writer: () => Writer
      keys: (table: string) => readonly string[]
    },
  ) {
    this.ctx = ctx
    this.may = of.may
    this.writer = of.writer
    this.keys = of.keys
    this.sends = of.copies.filter((b) => of.synced(b.copy.from))
    this.takes = of.copies.filter((b) => of.synced(b.copy.into))
    for (const { copy } of of.copies) {
      if (of.synced(copy.from) === of.synced(copy.into))
        fail(
          `the copy "${copy.name}": one of "${nameOf(copy.from)}" and "${nameOf(copy.into)}" is a synced table of this actor, and the other is of another's`,
        )
    }
    // A row that follows another is deleted with it, and no change says so: whoever it named would not be told.
    for (const { copy } of this.sends)
      if (of.follows(copy.from))
        fail(`the copy "${copy.name}": "${nameOf(copy.from)}" follows the rows of another table, and such a table is not copied`)
    for (const { copy } of this.takes) {
      // A device that wrote one would be written over by the next that is taken.
      if (!of.serverOnly(copy.into))
        fail(`the copy "${copy.name}": "${nameOf(copy.into)}" is written by the server alone, so \`write\` says \`'server'\` of it`)
      // No copy is made of a copy: so nothing goes round, and a row has one actor that it is true in.
      if (this.sends.some((s) => s.copy.from === copy.into))
        fail(`the copy "${copy.name}": "${nameOf(copy.into)}" is a copy, and is not copied on`)
      if (this.takes.some((t) => t.copy !== copy && t.copy.into === copy.into))
        fail(`the copy "${copy.name}": "${nameOf(copy.into)}" is the copy of another table already`)
    }
    if (new Set(of.copies.map((b) => b.copy.name)).size < of.copies.length) fail('two copies have one name')
  }

  private get sql(): Sql {
    const { sql } = this.ctx.storage
    if (!this.ready) {
      sql.exec(
        'create table if not exists _mofu_copies_owed (copy text not null, actor text not null, version integer not null, due integer not null, attempts integer not null default 0, primary key (copy, actor)) without rowid',
      )
      sql.exec('create index if not exists _mofu_copies_due on _mofu_copies_owed(due,version)')
      sql.exec(
        'create table if not exists _mofu_copies_taken (copy text not null, source text not null, version integer not null, primary key (copy, source)) without rowid',
      )
      sql.exec(
        'create table if not exists _mofu_copies_sent (copy text not null, actor text not null, primary key (copy, actor)) without rowid',
      )
      this.ready = true
    }
    return sql
  }

  private revision() {
    const { kv } = this.ctx.storage
    const next = (kv.get<number>('mofu-copy-revision') ?? 0) + 1
    if (!Number.isSafeInteger(next)) throw new Error('Copy revision exhausted')
    kv.put('mofu-copy-revision', next)
    return next
  }

  /** Notes who is owed what they have of a copy as it is now. It is written with whatever made it so. */
  private owe(copy: Copy, actor: Value | undefined, version: number) {
    if (typeof actor !== 'string' || actor === '') return
    this.sql.exec(
      'insert into _mofu_copies_owed(copy,actor,version,due) values (?, ?, ?, ?) ' + supersede,
      copy.name,
      actor,
      version,
      Date.now(),
    )
  }
  /** In the transaction of a change: whoever a changed row names, or named until now, and whoever came to be let in or not. */
  note(entry: Entry, touched: Iterable<string> = []) {
    if (this.sends.length === 0) return
    const version = this.revision()
    for (const c of entry.changes) {
      for (const { copy } of this.sends) {
        if (c.table !== nameOf(copy.from)) continue
        this.owe(copy, c.row[copy.actor], version)
        if (c.kind === 'update' && copy.actor in c.was) this.owe(copy, c.was[copy.actor], version)
      }
    }
    for (const identity of touched) this.noteIdentity(identity, version)
  }
  /** The actor is ended: everyone a row names is owed, and is sent that nothing is theirs. */
  end() {
    const version = this.revision()
    for (const { copy } of this.sends) this.oweAll(copy, version)
  }
  private oweAll(copy: Copy, version: number) {
    // Include past recipients if the mapping of the recipient column changed.
    const now = Date.now()
    this.sql.exec(
      'insert into _mofu_copies_owed(copy,actor,version,due) select copy,actor,?,? from _mofu_copies_sent where copy=? ' + supersede,
      version,
      now,
      copy.name,
    )
    const by = quoted(copy.actor)
    this.sql.exec(
      `insert into _mofu_copies_owed(copy,actor,version,due) select ?, ${by}, ?, ? from ${quoted(nameOf(copy.from))} where typeof(${by}) = 'text' and ${by} <> '' group by ${by} ${supersede}`,
      copy.name,
      version,
      now,
    )
  }
  /** Whether someone may connect has changed: what they are sent may be all of it, or none. */
  noteIdentity(identity: string, version = this.revision()) {
    for (const { copy } of this.sends) this.owe(copy, identity, version)
  }

  /** Earliest retry. Writes to the same recipient supersede its delayed
   * snapshot, so a retraction need not wait for an older update's backoff. */
  next(): number {
    if (!this.sends.length) return Infinity
    return Number(this.sql.exec('SELECT min(due) AS due FROM _mofu_copies_owed').one().due ?? Infinity)
  }

  deliver(): Promise<void> {
    if (!this.sends.length) return Promise.resolve()
    return (this.sending ??= this.send().finally(() => {
      this.sending = undefined
    }))
  }

  private async send() {
    const here = this.ctx.id.name ?? fail('A copy sender needs a named Durable Object')
    // Read bounded batches, including during a backfill. An unreachable
    // recipient must never monopolize the first page of the delivery queue.
    for (let batch = 0; batch < 16; batch++) {
      const ready = this.sql
        .exec<{ copy: string; actor: string; version: number; attempts: number }>(
          'SELECT copy,actor,version,attempts FROM _mofu_copies_owed WHERE due<=? ORDER BY due,version LIMIT 6',
          Date.now(),
        )
        .toArray()
      if (!ready.length) return
      await Promise.all(
        ready.map(async ({ copy: name, actor, version, attempts }) => {
          const bound = this.sends.find((s) => s.copy.name === name)
          if (!bound) {
            this.sql.exec('DELETE FROM _mofu_copies_owed WHERE copy=?', name)
            return
          }
          try {
            const rows = this.rowsOf(bound.copy, actor)
            // Record a possible delivery before RPC. A lost acknowledgement
            // cannot hide someone who may already have received private data.
            if (rows.length) this.sql.exec('INSERT OR IGNORE INTO _mofu_copies_sent VALUES(?,?)', name, actor)
            const hadRows =
              rows.length || this.sql.exec('SELECT 1 FROM _mofu_copies_sent WHERE copy=? AND actor=?', name, actor).toArray().length
            if (hadRows) {
              const target = bound.actors as unknown as { getByName(name: string): Taker }
              await target.getByName(actor).copied(name, here, version, rows)
              if (!rows.length) this.sql.exec('DELETE FROM _mofu_copies_sent WHERE copy=? AND actor=?', name, actor)
              this.sent++
            }
            this.sql.exec('DELETE FROM _mofu_copies_owed WHERE copy=? AND actor=? AND version<=?', name, actor, version)
          } catch (error) {
            const retry = Date.now() + Math.min(60_000, 1000 * 2 ** Math.min(6, attempts))
            this.sql.exec(
              'UPDATE _mofu_copies_owed SET due=?,attempts=attempts+1 WHERE copy=? AND actor=? AND version=?',
              retry,
              name,
              actor,
              version,
            )
            console.error('mofu: retrying copy ' + name, error)
          }
        }),
      )
    }
  }
  /** Where a copy is new to this actor, or is of other columns than it was, everyone it names is owed it. */
  begin() {
    // Initialize outside all write transactions. A rollback must not undo
    // table creation while the in-memory ready flag survives it.
    void this.sql
    if (!this.sends.length) return
    const { kv } = this.ctx.storage
    const known = kv.get<Record<string, string>>('mofu-copies') ?? {}
    const now = Object.fromEntries(
      this.sends.map(({ copy }) => [
        copy.name,
        JSON.stringify([nameOf(copy.from), nameOf(copy.into), copy.actor, copy.source, copy.columns]),
      ]),
    )
    for (const { copy } of this.sends) {
      if (known[copy.name] === now[copy.name]) continue
      this.oweAll(copy, this.revision())
    }
    if (JSON.stringify(known) !== JSON.stringify(now)) kv.put('mofu-copies', now)
  }
  /** What an actor is sent of a copy: the rows that name it and that an identity of its name may be sent, where that one may connect at all. */
  private rowsOf(copy: Copy, actor: string): Values[] {
    if (this.ctx.storage.kv.get(ENDED) || !this.may(actor)) return []
    const columns = copy.columns.map(([to, from]) => `${quoted(from)} as ${quoted(to)}`).join(', ')
    return this.sql
      .exec<Values>(
        `select ${columns || '1'} from ${quoted(nameOf(copy.from))} where ${quoted(copy.actor)} = ?1 and ${VISIBLE}`,
        actor,
        actor,
      )
      .toArray()
      .map((r) => Object.fromEntries(copy.columns.map(([k]) => [k, wire(r[k]!)])))
  }

  /** What another actor has of a copy for this one takes the place of what is held of that actor. An older one than was taken is left. */
  take(name: string, source: string, version: number, rows: Values[]) {
    const { copy } = this.takes.find((t) => t.copy.name === name) ?? fail(`this actor takes no copy "${name}"`)
    const table = nameOf(copy.into)
    const key = this.keys(table)
    const [taken] = this.sql
      .exec<{ version: number }>('select version from _mofu_copies_taken where copy = ? and source = ?', name, source)
      .toArray()
    if (!source || !Number.isSafeInteger(version) || version < 1) fail('Invalid copy delivery')
    if (taken && version <= taken.version) return
    const columns = copy.columns.map(([to]) => to)
    const writer = this.writer()
    const keyOf = (row: Values): Key => key.map((c) => row[c]!)
    writer.transaction(() => {
      const held = new Map(
        this.sql
          .exec<Values>(
            `select ${[copy.source, ...columns].map(quoted).join(', ')} from ${quoted(table)} where ${quoted(copy.source)} = ?`,
            source,
          )
          .toArray()
          .map((r) => [JSON.stringify(keyOf(r)), r]),
      )
      for (const sent of rows) {
        if (Object.keys(sent).length !== columns.length || !columns.every((c) => Object.hasOwn(sent, c)))
          fail('Invalid columns in ' + name)
        const row = { ...sent, [copy.source]: source }
        const k = JSON.stringify(keyOf(row))
        const was = held.get(k)
        held.delete(k)
        if (!was) {
          writer.insert(table, row)
          continue
        }
        const differs = Object.fromEntries(
          columns.filter((c) => !key.includes(c) && wire(was[c]!) !== row[c]!).map((c) => [c, row[c]!]),
        )
        if (Object.keys(differs).length > 0) writer.update(table, keyOf(row), differs)
      }
      for (const gone of held.values()) writer.delete(table, keyOf(gone))
      this.sql.exec(
        'insert into _mofu_copies_taken values (?, ?, ?) on conflict do update set version = excluded.version',
        name,
        source,
        version,
      )
    })
  }
}
