// What a device keeps in the app's own database, and what it does with a message (website/content/docs/spec). It knows of
// no socket. Its rules are the model's, which is run beside it.
//
// Built: tables held whole, values and counters, many sync actors. Not built: partitions and pages, rows that follow others,
// sets, maps and documents, attachments, presence and broadcast.

import type { Change, ChangeResult, Changes, Hello, Key, Operation, Push, Value, Welcome } from '@mofu-sync/server'
import { OutOfStep, confirm, mapKey, visible, type Row } from './rows.ts'
import { Table, type SyncedTable } from './table.ts'

export type Run = (query: string, params?: unknown[]) => Promise<Record<string, unknown>[]>
export type Transactions = {
  /** Statements run as one transaction, on the database the app writes through. Where `body` throws, none is kept. */
  transaction<T>(body: (sql: Run) => Promise<T>): Promise<T>
}

/** What came of an operation. `removed`: no result will come, and it may have been applied. `reset`, with no answer: it was never sent. */
export type Outcome = { actor: string; op: Operation; result: ChangeResult | 'removed'; reason?: string }

/** One connection to an actor. What is in it is gone when the connection is. */
export type Session = {
  readonly actor: string
  welcome?: Welcome
  /** The parts of a difference, until its last. */
  aside: Change[]
  caughtUp: boolean
  pushed: boolean
}

/** Another has this database's client id, or the database was set back: the actor has applied what it never sent. */
export class ClientUnconfirmed extends Error {}

type State = { name: string; id: string | null; cursor: number | null; seen: number; synced_identity: string | null; sent: number | null; last_batch: number }

/** How large a batch is let grow, as text. */
const BATCH = 1_000_000

export class Device {
  private db: Transactions
  private tables: Map<string, Table>
  private contract: string
  private manifest: string
  client = ''

  /** `contract` is what it says in hello. `manifest` is kept beside the outbox, for a later build to say whether it can read that. */
  constructor(db: Transactions, options: { tables: SyncedTable[]; contract: string; manifest: string }) {
    this.db = db
    this.contract = options.contract
    this.manifest = options.manifest
    this.tables = new Map(options.tables.map((t) => [t.name, new Table(t)]))
    for (const t of options.tables) {
      const not = t.partitionBy || t.paged || t.follows || t.columns.some((c) => (c.representation !== 'value' && c.representation !== 'counter') || c.type === 'blob' || c.attachment)
      if (not) throw new Error(`"${t.name}" is synced in a way this client does not have yet`)
    }
  }

  /**
   * Makes Mofu's tables, and the triggers as the app's tables now are. `adds` says whether this build's contract only adds to
   * the one the outbox was written under: where it does not, what is in the outbox would mean something else, and is handed back.
   */
  start(newClient: string, adds: (manifest: string) => boolean): Promise<Outcome[]> {
    return this.db.transaction(async (sql) => {
      await sql('create table if not exists mofu_client (one integer primary key check (one = 1), client text not null, seq integer not null, quiet integer not null, manifest text not null)')
      await sql('create table if not exists mofu_actors (name text primary key not null, id text, cursor integer, seen integer not null default 0, synced_identity text, sent integer, last_batch integer not null)')
      // With a rowid: SQLite tells of no write to a table without one, and the app's queries read this.
      await sql('create table if not exists mofu_rows (actor text not null, "table" text not null, "key" text not null, arrival integer, pending integer, mofu text not null, primary key (actor, "table", "key"))')
      await sql('create table if not exists mofu_outbox (seq integer primary key, actor text not null, "table" text not null, "key" text not null, op text not null)')
      await sql('create index if not exists mofu_outbox_key on mofu_outbox (actor, "table", "key")')
      await sql('insert into mofu_client select 1, ?, 0, 0, ? where not exists (select 1 from mofu_client)', [newClient, this.manifest])
      const [here] = (await sql('select client, manifest from mofu_client')) as { client: string; manifest: string }[]
      this.client = here!.client
      const there = new Map((await sql(`select name, sql from sqlite_master where type = 'trigger' and name like 'mofu\\_%' escape '\\'`)).map((r) => [r.name as string, r.sql as string]))
      for (const t of this.tables.values()) {
        const [unknown] = await sql(`select 1 from "${t.def.name.replaceAll('"', '""')}" where "${t.def.actor.replaceAll('"', '""')}" is not null and not exists (select 1 from mofu_rows where "table" = ?) limit 1`, [t.def.name])
        if (unknown) throw new Error(`"${t.def.name}" has rows from before it was synced, which this client cannot take yet`)
        for (const { name, sql: made } of t.triggers) {
          if (there.get(name)?.toLowerCase() !== made.toLowerCase()) {
            await sql(`drop trigger if exists "${name.replaceAll('"', '""')}"`)
            await sql(made)
          }
          there.delete(name)
        }
      }
      for (const name of there.keys()) await sql(`drop trigger "${name.replaceAll('"', '""')}"`)
      const told: Outcome[] = []
      if (here!.manifest !== this.manifest) {
        if (!adds(here!.manifest)) await hush(sql, async () => {
          for (const a of (await sql('select * from mofu_actors')) as State[]) told.push(...(await this.reset(sql, a)))
        })
        // Columns the build before did not know must arrive.
        await sql('update mofu_actors set cursor = null')
        await sql('update mofu_client set manifest = ?', [this.manifest])
      }
      return told
    })
  }

  // ---- a connection ----

  open(actor: string): Promise<{ session: Session; hello: Hello }> {
    return this.db.transaction(async (sql) => {
      await sql('insert into mofu_actors (name, last_batch) select ?, seq from mofu_client where not exists (select 1 from mofu_actors where name = ?)', [actor, actor])
      const a = await this.state(sql, actor)
      return {
        session: { actor, aside: [], caughtUp: false, pushed: false },
        hello: { type: 'hello', contract: this.contract, client: this.client, actor: a.id, cursor: a.cursor, syncedIdentity: a.synced_identity },
      }
    })
  }

  /** What the outbox holds that can be sent now: one batch at a time, and the same one until it is confirmed. */
  push(session: Session): Promise<Push | undefined> {
    if (!session.caughtUp) return Promise.resolve(undefined)
    return this.db.transaction(async (sql) => {
      const a = await this.state(sql, session.actor)
      if (a.sent !== null && session.pushed) return undefined
      const ops: Operation[] = []
      if (a.sent !== null) ops.push(...(await sql('select seq, "table", op from mofu_outbox where actor = ? and seq <= ? order by seq', [a.name, a.sent])).map(operation))
      else {
        // As many as one message may hold, and one at least.
        const some = await sql('select seq, "table", op from (select *, sum(length(op)) over (order by seq) - length(op) as before from mofu_outbox where actor = ?) where before < ? order by seq', [a.name, BATCH])
        if (some.length === 0) return undefined
        ops.push(...some.map(operation))
        a.sent = ops.at(-1)!.seq
        // Written before it is sent, so that it is this batch that is sent again.
        await sql('update mofu_actors set sent = ?, last_batch = ? where name = ?', [a.sent, a.sent, a.name])
      }
      session.pushed = true
      return { type: 'push', batch: a.sent, ops } satisfies Push
    })
  }

  /** The actor says who it is. */
  async welcome(session: Session, m: Welcome): Promise<void> {
    await this.db.transaction(async (sql) => {
      if (m.lastBatch > (await this.state(sql, session.actor)).last_batch) throw new ClientUnconfirmed()
      // It has nothing to continue from, and keeps its rows until the actor's have come.
      if (m.fullResync) await sql('update mofu_actors set cursor = null where name = ?', [session.actor])
    })
    session.welcome = m
  }

  /** What has changed. It is taken in whole with its last part. Gives nothing for a part that is not the last, which is to be answered with `next`. */
  async receive(session: Session, m: Changes): Promise<{ outcomes: Outcome[] } | undefined> {
    for (const c of m.changes) session.aside.push(c)
    if (m.more) return undefined
    const changes = session.aside
    session.aside = []
    const outcomes = await this.quietly((sql) => this.take(sql, session, changes, m))
    if (m.caughtUp) session.caughtUp = true
    return { outcomes }
  }
  private async take(sql: Run, session: Session, changes: Change[], m: Changes): Promise<Outcome[]> {
    const a = await this.state(sql, session.actor)
    const outcomes: Outcome[] = []
    const whole = m.after === undefined
    if (whole) {
      // Another actor than the one synced with: what was made on the rows of the old is not sent to the new.
      if (a.id !== null && a.id !== session.welcome!.actor) {
        outcomes.push(...(await this.reset(sql, a)))
        a.seen = 0
      }
      a.id = session.welcome!.actor
      a.synced_identity = session.welcome!.identity
    } else if (m.after !== a.cursor) throw new OutOfStep(`a message after ${m.after} reached a device at ${a.cursor}`)

    const through = m.batch?.number ?? 0
    const leaving = m.batch ? (await sql('select seq, "table", op from mofu_outbox where actor = ? and seq <= ? order by seq', [a.name, through])).map(operation) : []
    const results = new Map((m.results ?? []).map(([seq, result, reason]) => [seq, { result, reason }]))
    for (const op of leaving) outcomes.push({ actor: a.name, op, result: 'removed', ...results.get(op.seq) })
    if (leaving.length > 0) await sql('delete from mofu_outbox where actor = ? and seq <= ?', [a.name, through])
    if (a.sent !== null && a.sent <= through) a.sent = null

    const byTable = (of: { table: string }[]) => Map.groupBy(of, (x) => x.table) as Map<string, any[]>
    const [sent, left] = [byTable(changes) as Map<string, Change[]>, byTable(leaving) as Map<string, Operation[]>]
    for (const t of this.tables.values()) {
      const of = sent.get(t.def.name) ?? []
      const keys = new Map<string, Key>([...of, ...(left.get(t.def.name) ?? [])].map((x) => [mapKey(x.key), x.key]))
      if (whole) {
        for (const { k } of await sql(t.keys, [a.name])) keys.set(k as string, JSON.parse(k as string) as Key)
        for (const { op } of await sql('select op from mofu_outbox where actor = ? and "table" = ?', [a.name, t.def.name])) {
          const { key } = JSON.parse(op as string) as Operation
          keys.set(mapKey(key), key)
        }
      }
      await this.work(sql, a.name, t, [...keys.values()], (held) => {
        if (whole) for (const k of held.keys()) held.set(k, null)
        for (const c of of) held.set(mapKey(c.key), confirm(held.get(mapKey(c.key)) ?? null, c))
      }, m.batch)
    }
    await sql('update mofu_actors set id = ?, cursor = ?, seen = ?, synced_identity = ?, sent = ? where name = ?', [a.id, m.version, Math.max(a.seen, m.version), a.synced_identity, a.sent, a.name])
    return outcomes
  }

  /**
   * Reads the confirmed rows of some keys, lets them be changed, and writes what the app then sees of them. `batch` is one just
   * confirmed: what is left in the outbox was made on top of what it wrote.
   */
  private async work(sql: Run, actor: string, t: Table, keys: Key[], change: (confirmed: Map<string, Row | null>) => void, batch?: Changes['batch']) {
    if (keys.length === 0) return
    const given = JSON.stringify(keys)
    const confirmed = new Map<string, Row | null>()
    const shown = new Map<string, Values | null>()
    const known = new Set<string>()
    for (const r of await sql(t.read, [given, actor, actor])) {
      const k = mapKey(keys[r.i as number]!)
      const kept = r.mofu === null ? null : (JSON.parse(r.mofu as string) as Kept)
      if (kept) known.add(k)
      const values = kept && kept.gens.length > 0 ? Object.fromEntries(t.columns.map((c, i) => [c, r[`c${i}`] as Value])) : null
      shown.set(k, values)
      confirmed.set(k, !kept ? null : r.pending ? kept.was! : { gens: kept.gens, versions: kept.versions, restarted: kept.restarted, arrival: r.arrival as number, values: values! })
    }
    change(confirmed)
    const ops = new Map<string, Operation[]>()
    for (const r of await sql(t.operations, [actor, batch?.number ?? 0, given])) {
      const op = operation({ ...r, table: t.def.name })
      const k = mapKey(op.key)
      if (batch && rebase(op, confirmed.get(k) ?? null, batch)) await sql(`update mofu_outbox set op = json_set(op, '$.values', json(?)) where seq = ?`, [JSON.stringify(op.kind === 'update' && op.values), op.seq])
      ops.set(k, [...(ops.get(k) ?? []), op])
    }
    const out = { insert: [] as Value[][], update: [] as Value[][], delete: [] as Key[], keep: [] as object[], forget: [] as Key[] }
    for (const key of keys) {
      const k = mapKey(key)
      const was = confirmed.get(k) ?? null
      const mine = ops.get(k)
      const row = mine ? visible(was, mine, t.counters) : was
      const before = shown.get(k)
      const values = row && t.columns.map((c) => row.values[c] ?? null)
      if (values && !before) out.insert.push(values)
      else if (values && t.columns.some((c, i) => before![c] !== values[i])) out.update.push(values)
      else if (!values && before) out.delete.push(key)
      if (!row && !mine) {
        if (known.has(k)) out.forget.push(key)
        continue
      }
      const { gens, versions, restarted } = row ?? { gens: [], versions: {}, restarted: {} }
      out.keep.push({ k: key, a: row?.arrival ?? null, p: mine ? 1 : null, m: { gens, versions, restarted, ...(mine && { was }) } satisfies Kept })
    }
    // What goes, goes first: another row may take its place in an index of the app's.
    if (out.delete.length > 0) await sql(t.delete, [actor, JSON.stringify(out.delete)])
    if (out.update.length > 0) await sql(t.update, [JSON.stringify(out.update), actor])
    if (out.insert.length > 0) await sql(t.insert, [actor, JSON.stringify(out.insert)])
    if (out.forget.length > 0) await sql(t.forget, [actor, JSON.stringify(out.forget)])
    if (out.keep.length > 0) await sql(t.keep, [actor, JSON.stringify(out.keep)])
  }

  // ---- what ends ----

  /** Continuity with the actor is lost: the outbox is emptied and handed back. What was in flight may have been applied; the rest was never sent. */
  private async reset(sql: Run, a: State, all = false): Promise<Outcome[]> {
    const ops = (await sql('select seq, "table", op from mofu_outbox where actor = ? order by seq', [a.name])).map(operation)
    await sql('delete from mofu_outbox where actor = ?', [a.name])
    for (const t of this.tables.values()) {
      const keys = new Map(ops.filter((o) => o.table === t.def.name).map((o) => [mapKey(o.key), o.key]))
      await this.work(sql, a.name, t, [...keys.values()], () => {})
    }
    const outcomes = ops.map((op): Outcome => ({ actor: a.name, op, result: all || (a.sent !== null && op.seq <= a.sent) ? 'removed' : 'reset' }))
    a.sent = null
    await sql('update mofu_actors set sent = null where name = ?', [a.name])
    return outcomes
  }

  /** The database goes on as a new client. What was not confirmed may have been sent by the database it came from, so none is sent again. */
  async startAsNewClient(client: string): Promise<Outcome[]> {
    const told = await this.quietly(async (sql) => {
      const told: Outcome[] = []
      for (const a of (await sql('select * from mofu_actors')) as State[]) told.push(...(await this.reset(sql, a, true)))
      await sql('update mofu_actors set cursor = null')
      await sql('update mofu_client set client = ?', [client])
      return told
    })
    this.client = client
    return told
  }

  /** The rows of an actor leave the device. Where something has not been answered it gives nothing and changes nothing, but with `discard`. */
  letGo(actor: string, discard: boolean): Promise<Outcome[] | undefined> {
    return this.quietly(async (sql) => {
      const [a] = (await sql('select * from mofu_actors where name = ?', [actor])) as State[]
      if (!a) return []
      const [waiting] = await sql('select 1 from mofu_outbox where actor = ? limit 1', [actor])
      if (waiting && !discard) return undefined
      const outcomes = await this.reset(sql, a)
      for (const t of this.tables.values()) await sql(`delete from "${t.def.name.replaceAll('"', '""')}" where "${t.def.actor.replaceAll('"', '""')}" = ?`, [actor])
      await sql('delete from mofu_rows where actor = ?', [actor])
      await sql('delete from mofu_actors where name = ?', [actor])
      return outcomes
    })
  }

  /** It cannot go on from where it is, and takes the actor whole when it next connects. */
  async giveUpCursor(actor: string) {
    await this.db.transaction((sql) => sql('update mofu_actors set cursor = null where name = ?', [actor]))
  }

  // ---- what is asked of it ----

  table(name: string): SyncedTable {
    return this.tables.get(name)!.def
  }

  /** The actors with something not answered, and the last seq of each. */
  pending(): Promise<Map<string, { first: number; last: number }>> {
    return this.db.transaction(async (sql) => new Map((await sql('select actor, min(seq) as first, max(seq) as last from mofu_outbox group by actor order by actor')).map((r) => [r.actor as string, { first: r.first as number, last: r.last as number }])))
  }

  private async state(sql: Run, name: string): Promise<State> {
    const [a] = (await sql('select * from mofu_actors where name = ?', [name])) as State[]
    if (!a) throw new Error(`"${name}" was let go of`)
    return a
  }
  private quietly<T>(body: (sql: Run) => Promise<T>): Promise<T> {
    return this.db.transaction((sql) => hush(sql, () => body(sql)))
  }
}

/** The triggers do not record what is written meanwhile. It is within a transaction, so no other connection sees the flag, and none writes. */
async function hush<T>(sql: Run, body: () => Promise<T>): Promise<T> {
  await sql('update mofu_client set quiet = 1')
  const made = await body()
  await sql('update mofu_client set quiet = 0')
  return made
}

type Values = Record<string, Value>
/** What `mofu_rows` has in its last column. `was` is the confirmed row of one the outbox names, with its values. */
type Kept = Pick<Row, 'gens' | 'versions' | 'restarted'> & { was?: Row | null }

/** A value written over one the batch wrote was made knowing of it. */
function rebase(op: Operation, row: Row | null, batch: NonNullable<Changes['batch']>): boolean {
  if (op.kind !== 'update' || !row?.gens.includes(op.gen)) return false
  let moved = false
  for (const [c, w] of Object.entries(op.values ?? {})) {
    const version = row.versions[c] ?? row.arrival!
    if (version > batch.after && version <= batch.version && version > w.base) (w.base = version), (moved = true)
  }
  return moved
}
/** An operation as the outbox has it. SQLite's JSON says null where there is none. */
const operation = (r: Record<string, unknown>): Operation => {
  const op = JSON.parse(r.op as string)
  for (const w of [...Object.values(op.values ?? {}), ...Object.values(op.amounts ?? {})] as any[]) if (w && typeof w === 'object' && w.on === null) delete w.on
  if (op.after === null) delete op.after
  return { seq: r.seq, table: r.table, ...op } as Operation
}
