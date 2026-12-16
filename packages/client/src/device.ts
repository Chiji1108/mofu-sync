// What a device keeps in the app's own database, and what it does with a message (website/content/docs/spec). It knows of
// no socket. Its rules are the model's, which is run beside it.
//
// Built: tables held whole, by the partition and by the page, values and counters, rows that follow others, many sync
// actors. Not built: sets, maps and documents, attachments, presence and broadcast.

import type { Manifest, TableDefinition } from '@mofu-sync/definition'
import type { Ask, Change, ChangeResult, Changes, Hello, Key, Operation, Page, Push, Value, Welcome } from '@mofu-sync/server'
import { OutOfStep, confirm, join, mapKey, reaches, visible, type Lives, type Place, type Ranges, type Row } from './rows.ts'
import { Table, type SyncedTable } from './table.ts'

export type Run = (query: string, params?: unknown[]) => Promise<Record<string, unknown>[]>
export type Transactions = {
  /** Statements run as one transaction, on the database the app writes through. Where `body` throws, none is kept. */
  transaction<T>(body: (sql: Run) => Promise<T>): Promise<T>
}

/** What came of an operation of the app's that was not applied. The row is already as the server has it. */
export type OperationOutcome = {
  /** Of this database alone, and never given again: of two that name one row, the greater is of the later write. */
  id: number
  actor: string
  table: string
  key: Values
  change: Operation['kind']
  /** What it wrote, by column, and for a counter of an update what it added; null for a delete. */
  values: Values | null
  outcome:
    | { kind: 'rejected'; reason?: string }
    | { kind: 'gone' }
    | { kind: 'removed' } // no result will come, and it may have been applied
    | { kind: 'reset' } // it was never sent, and will not be
}

/** One connection to an actor. What is in it is gone when the connection is. */
export type Session = {
  readonly actor: string
  welcome?: Welcome
  /** The parts of a difference, until its last. */
  aside: Change[]
  /** Pages as of a later version than the cursor, for the changes that bring it there. */
  pages: Aside[]
  /** It has a part, and not the last. */
  inParts: boolean
  caughtUp: boolean
  pushed: boolean
  /** What was asked for and not answered, by the number of the request. */
  asked: Map<number, Ask>
  requests: number
}

type Aside = { ask: Ask; page: Page }

/** A partition of a table, of one actor. One that is not partitioned is one, of null. */
export type Part = { actor: string; table: string; partition: Value }

/** Another has this database's client id, or the database was set back: the actor has applied what it never sent. */
export class ClientUnconfirmed extends Error {}

type State = { name: string; id: string | null; cursor: number | null; seen: number; synced_identity: string | null; sent: number | null; last_batch: number }

/**
 * A partition the app wants or has rows of. `ranges` has those held, and `places` those the app wants to read on from and that
 * have not come. What is to be asked for follows from these alone, whenever it is looked at and by whom.
 */
type Partition = { actor: string; table: string; partition: string; wanted: 0 | 1; places: string; ranges: string }
const parsed = (p: Partition) => ({ ...p, places: JSON.parse(p.places) as Place[], ranges: JSON.parse(p.ranges) as Ranges })
const headOf = (ranges: Ranges) => ranges.find(([, through]) => through === null)

/** How many rows are asked for by key at once. */
const KEYS = 500
/** How large a batch is let grow, as text. */
const BATCH = 1_000_000

/** The database was first opened for another account. Nothing was changed. */
export class AnotherAccountError extends Error {}

export class Device {
  private db: Transactions
  private tables: Map<string, Table>
  private contract: string
  private manifest: string
  private account: string
  client = ''

  /** `account` is whose the database is. `contract` is what it says in hello. `manifest` is kept beside the outbox, for a later build to say whether it can read that. */
  constructor(db: Transactions, options: { account: string; tables: SyncedTable[]; contract: string; manifest: string }) {
    this.db = db
    this.account = options.account
    this.contract = options.contract
    this.manifest = options.manifest
    this.tables = new Map()
    const add = (def: SyncedTable): Table => {
      const there = this.tables.get(def.name)
      if (there) return there
      const parent = def.follows && add(options.tables.find((t) => t.name === def.follows!.table)!)
      const t = new Table(def)
      t.parent = parent
      parent?.followed.push(t)
      this.tables.set(def.name, t)
      return t
    }
    for (const t of options.tables) {
      add(t)
      const not = t.columns.some((c) => (c.representation !== 'value' && c.representation !== 'counter') || c.type === 'blob' || c.attachment)
      if (not) throw new Error(`"${t.name}" is synced in a way this client does not have yet`)
    }
  }

  /**
   * Makes Mofu's tables, and the triggers as the app's tables now are. `adds` says whether this build's contract only adds to
   * the one the outbox was written under: where it does not, what is in the outbox would mean something else, and is handed back.
   */
  start(newClient: string, adds: (manifest: string) => boolean): Promise<void> {
    return this.db.transaction(async (sql) => {
      await sql('create table if not exists mofu_client (one integer primary key check (one = 1), client text not null, account text not null, seq integer not null, quiet integer not null, manifest text not null)')
      await sql('create table if not exists mofu_actors (name text primary key not null, id text, cursor integer, seen integer not null default 0, synced_identity text, sent integer, last_batch integer not null)')
      // With a rowid: SQLite tells of no write to a table without one, and the app's queries read this.
      await sql('create table if not exists mofu_rows (actor text not null, "table" text not null, "key" text not null, arrival integer, pending integer, mofu text not null, primary key (actor, "table", "key"))')
      await sql('create index if not exists mofu_rows_pending on mofu_rows (actor, "table") where pending')
      await sql('create table if not exists mofu_outbox (seq integer primary key, actor text not null, "table" text not null, "key" text not null, op text not null)')
      await sql('create index if not exists mofu_outbox_key on mofu_outbox (actor, "table", "key")')
      await sql('create table if not exists mofu_partitions (actor text not null, "table" text not null, "partition" text not null, wanted integer not null, places text not null, ranges text not null, primary key (actor, "table", "partition"))')
      await sql('create table if not exists mofu_asked (actor text not null, "table" text not null, "key" text not null, primary key (actor, "table", "key"))')
      await sql('create table if not exists mofu_outcomes (id integer primary key, outcome text not null)')
      await sql('insert into mofu_client select 1, ?, ?, 0, 0, ? where not exists (select 1 from mofu_client)', [newClient, this.account, this.manifest])
      const [here] = (await sql('select client, account, manifest from mofu_client')) as { client: string; account: string; manifest: string }[]
      // Nothing of one person's is sent, or shown through Mofu, as another's.
      if (here!.account !== this.account) throw new AnotherAccountError('this database is of another account: open one of its own for each')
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
      if (here!.manifest !== this.manifest) {
        if (!adds(here!.manifest)) await hush(sql, async () => {
          const before = JSON.parse(here!.manifest) as Partial<Manifest>
          for (const a of (await sql('select * from mofu_actors')) as State[]) await this.reset(sql, a, false, before.tables)
          // A table that began or ceased to be partitioned has no partition it had.
          for (const t of this.tables.values()) await sql(`delete from mofu_partitions where "table" = ? and ("partition" = 'null') = ?`, [t.def.name, t.def.partitionBy ? 1 : 0])
        })
        // Columns the build before did not know must arrive.
        await sql('update mofu_actors set cursor = null')
        await sql('update mofu_client set manifest = ?', [this.manifest])
      }
    })
  }

  // ---- a connection ----

  open(actor: string): Promise<{ session: Session; hello: Hello }> {
    return this.db.transaction(async (sql) => {
      await this.know(sql, actor)
      // A table that is not partitioned is one partition, which every device wants.
      for (const t of this.tables.values()) if (t.asked && !t.def.partitionBy) await this.mark(sql, { actor, table: t.def.name, partition: null })
      const a = await this.state(sql, actor)
      return {
        session: { actor, aside: [], pages: [], inParts: false, caughtUp: false, pushed: false, asked: new Map(), requests: 0 },
        hello: { type: 'hello', contract: this.contract, client: this.client, account: this.account, actor: a.id, cursor: a.cursor, syncedIdentity: a.synced_identity },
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

  /** What has changed. It is taken in whole with its last part. It was not for a part that is not the last, which is to be answered with `next`. */
  async receive(session: Session, m: Changes): Promise<boolean> {
    for (const c of m.changes) session.aside.push(c)
    if (m.more) {
      session.inParts = true
      return false
    }
    const changes = session.aside
    session.aside = []
    session.inParts = false
    await this.quietly((sql) => this.take(sql, session, changes, m))
    if (m.caughtUp) session.caughtUp = true
    return true
  }
  private async take(sql: Run, session: Session, changes: Change[], m: Changes): Promise<void> {
    const a = await this.state(sql, session.actor)
    const whole = m.after === undefined
    const { id: first, synced_identity: was } = a
    if (whole) {
      // Another actor than the one synced with: what was made on the rows of the old is not sent to the new.
      if (a.id !== null && a.id !== session.welcome!.actor) {
        await this.reset(sql, a)
        a.seen = 0
        // Places are versions of the old one's, and the new counts its own.
        await sql(`update mofu_partitions set places = '[]' where actor = ?`, [a.name])
      }
      a.id = session.welcome!.actor
      a.synced_identity = session.welcome!.identity
    } else if (m.after !== a.cursor) throw new OutOfStep(`a message after ${m.after} reached a device at ${a.cursor}`)

    const anew = whole && was !== null && was !== a.synced_identity && a.id === first
    const through = m.batch?.number ?? 0
    const leaving = m.batch ? (await sql('select seq, "table", op from mofu_outbox where actor = ? and seq <= ? order by seq', [a.name, through])).map(operation) : []
    const results = new Map((m.results ?? []).map(([seq, result, reason]) => [seq, { result, reason }]))
    await this.keep(sql, a.name, leaving, (op) => results.get(op.seq) ?? { result: 'removed' })
    if (leaving.length > 0) await sql('delete from mofu_outbox where actor = ? and seq <= ?', [a.name, through])
    if (a.sent !== null && a.sent <= through) a.sent = null

    const byTable = (of: { table: string }[]) => Map.groupBy(of, (x) => x.table) as Map<string, any[]>
    const [sent, left] = [byTable(changes) as Map<string, Change[]>, byTable(leaving) as Map<string, Operation[]>]
    if (whole) {
      await sql('delete from mofu_partitions where actor = ? and not wanted', [a.name])
      await sql(`update mofu_partitions set ranges = '[]' where actor = ?`, [a.name])
    }
    // Pages of no later than this are taken in before the changes, which say what has come of their rows since.
    const from = a.cursor
    for (const p of session.pages.splice(0)) {
      if (p.page.version > m.version) session.pages.push(p)
      else await this.include(sql, session, p, from!)
    }
    await this.work(sql, a.name, async (t) => {
      const of = sent.get(t.def.name) ?? []
      const ranges = new Map(!t.asked || of.length === 0 ? [] : (await this.partitions(sql, a.name, t)).map((p) => [p.partition, p.ranges]))
      const keys = new Map<string, Key>([...of, ...(left.get(t.def.name) ?? [])].map((x) => [mapKey(x.key), x.key]))
      if (whole) {
        for (const { k } of [...(await sql(t.keys, [a.name])), ...(await sql(t.aside, [a.name]))]) keys.set(k as string, JSON.parse(k as string) as Key)
      }
      // An update left in the outbox may have been made on what the batch wrote, though nothing more is said of its row.
      if (whole || m.batch) {
        for (const { k } of await sql(`select distinct op -> '$.key' as k from mofu_outbox where actor = ? and "table" = ?${whole ? '' : ` and op ->> '$.kind' = 'update'`}`, [a.name, t.def.name])) keys.set(k as string, JSON.parse(k as string) as Key)
      }
      return { keys: [...keys.values()], change: (held) => {
        if (whole) for (const k of held.keys()) held.set(k, null)
        for (const c of of) {
          const row = held.get(mapKey(c.key)) ?? null
          // The actor does not know what is held of these, and sends what changed in all of them.
          if ((t.asked || t.parent) && !(c.kind === 'insert' ? !t.asked || ranges.get(t.partitionOf(c.values))?.some(([after, through]) => c.arrival > after && (through === null || c.arrival <= through)) : row?.gens.includes(c.gen))) continue
          held.set(mapKey(c.key), confirm(row, c))
        }
      } }
    }, m.batch)
    // Let in anew, as another member than before: what was written as the one before is not sent. What the actor had applied of it was
    // told above, so none of the rest was.
    if (anew) {
      a.sent = null
      await this.reset(sql, a)
    }
    await sql('update mofu_actors set id = ?, cursor = ?, seen = ?, synced_identity = ?, sent = ? where name = ?', [a.id, m.version, Math.max(a.seen, m.version), a.synced_identity, a.sent, a.name])
  }

  /**
   * Changes the confirmed rows, and writes what the app then sees of them. `of` says of a table which rows are looked at and what is
   * changed. The tables are in the order in which they follow each other: what becomes of a row becomes of those that follow
   * it. `batch` is one just confirmed: what is left in the outbox was made on top of what it wrote.
   */
  private async work(sql: Run, actor: string, of: (t: Table) => Promise<Work | undefined> | Work | undefined, batch?: Changes['batch']) {
    /** The rows that came, went, or are now others under their keys, by table: to the app, or as confirmed. */
    const moved = new Map<Table, { keys: Key[]; ended: Set<string> }>()
    for (const t of this.tables.values()) {
      const { keys: named = [], change } = (await of(t)) ?? {}
      const from = t.parent && moved.get(t.parent)
      const following = from?.keys.length ? await sql(t.following, [actor, JSON.stringify(from.keys)]) : []
      const keys = named.concat(following.map((r) => JSON.parse(r.k as string) as Key))
      if (keys.length === 0) continue
      const rows = await this.look(sql, actor, t, keys, (held) => {
        if (from?.ended.size) for (const [k, row] of held) if (row && from.ended.has(mapKey(t.parentOf(row.values)))) held.set(k, null)
        change?.(held)
      }, batch)
      await this.show(sql, actor, t, rows)
      if (t.followed.length === 0) continue
      const ended = rows.filter((r) => r.before.was && !r.was?.gens.includes(r.before.was.gens[0]!))
      moved.set(t, { keys: rows.filter((r) => mapKey(r.before.gens) !== mapKey(r.row?.gens ?? []) || ended.includes(r)).map((r) => r.key), ended: new Set(ended.map((r) => mapKey(r.key))) })
    }
  }
  /** Reads some rows as confirmed, lets them be changed, and works out what the app then sees of them. */
  private async look(sql: Run, actor: string, t: Table, keys: Key[], change?: Work['change'], batch?: Changes['batch']): Promise<Looked[]> {
    const rows = new Map(keys.map((key) => [mapKey(key), { key, before: { was: null, shown: null, gens: [] }, was: null, mine: [], row: null, lives: [] } as Looked]))
    const given = JSON.stringify([...rows.values()].map((r) => r.key))
    const all = [...rows.values()]
    for (const r of await sql(t.read, [given, actor, actor])) {
      if (r.mofu === null) continue
      const kept = JSON.parse(r.mofu as string) as Kept
      const shown = kept.gens.length > 0 ? Object.fromEntries(t.columns.map((c, i) => [c, r[`c${i}`] as Value])) : null
      const was = r.pending ? kept.was! : { gens: kept.gens, versions: kept.versions, restarted: kept.restarted, arrival: r.arrival as number, values: shown! }
      all[r.i as number]!.before = { was, shown, gens: kept.gens, known: true }
    }
    const held = new Map([...rows].map(([k, r]) => [k, r.before.was]))
    change?.(held)
    for (const r of await sql(t.operations, [actor, batch?.number ?? 0, given])) {
      const op = operation({ ...r, table: t.def.name })
      rows.get(mapKey(op.key))!.mine.push(op)
    }
    let parents: Map<string, Looked> | undefined
    if (t.parent) {
      const of: Key[] = []
      for (const r of held.values()) if (r) of.push(t.parentOf(r.values))
      for (const r of all) for (const op of r.mine) if (op.kind === 'insert') of.push(t.parentOf(op.values))
      parents = new Map(of.length === 0 ? [] : (await this.look(sql, actor, t.parent, of)).map((r) => [mapKey(r.key), r]))
    }
    for (const [k, r] of rows) {
      const was = held.get(k)!
      // A row is held where the one it follows is.
      r.was = was && parents && !parents.get(mapKey(t.parentOf(was.values)))!.was ? null : was
      if (batch) for (const op of r.mine) if (rebase(op, r.was, batch)) await sql(`update mofu_outbox set op = json_set(op, '$.values', json(?)) where seq = ?`, [JSON.stringify(op.kind === 'update' && op.values), op.seq])
      Object.assign(r, visible(r.was, r.mine, t, parents))
    }
    return all
  }
  /** Writes what the app sees of some rows where it is another than before, and what is kept of them. */
  private async show(sql: Run, actor: string, t: Table, rows: Looked[]) {
    const out = { insert: [] as Value[][], update: [] as Value[][], delete: [] as Key[], keep: [] as object[], forget: [] as Key[] }
    for (const { key, before, was, mine, row } of rows) {
      const values = row && t.columns.map((c) => row.values[c] ?? null)
      if (values && !before.shown) out.insert.push(values)
      else if (values && t.columns.some((c, i) => before.shown![c] !== values[i])) out.update.push(values)
      else if (!values && before.shown) out.delete.push(key)
      if (!row && !was && mine.length === 0) {
        if (before.known) out.forget.push(key)
        continue
      }
      const { gens, versions, restarted } = row ?? { gens: [], versions: {}, restarted: {} }
      // One that is confirmed and not seen left the app's table as the row it follows was deleted.
      const apart = mine.length > 0 || !row
      out.keep.push({ k: key, a: row?.arrival ?? null, p: apart ? 1 : null, m: { gens, versions, restarted, ...(apart && { was }) } satisfies Kept })
    }
    // What goes, goes first: another row may take its place in an index of the app's.
    if (out.delete.length > 0) await sql(t.delete, [actor, JSON.stringify(out.delete)])
    if (out.update.length > 0) await sql(t.update, [JSON.stringify(out.update), actor])
    if (out.insert.length > 0) await sql(t.insert, [actor, JSON.stringify(out.insert)])
    if (out.forget.length > 0) await sql(t.forget, [actor, JSON.stringify(out.forget)])
    if (out.keep.length > 0) await sql(t.keep, [actor, JSON.stringify(out.keep)])
  }

  // ---- partitions and pages ----

  /** The app wants a partition: the newest of it, or all where the table is not paged, and every new row from then on. */
  want(p: Part): Promise<void> {
    return this.db.transaction(async (sql) => {
      await this.know(sql, p.actor)
      await this.mark(sql, p)
    })
  }
  /** It wants to read on from some places in a partition it wants. With none given, it is from where the head begins. */
  read(p: Part, places?: Place[]): Promise<Place[]> {
    return this.db.transaction(async (sql) => {
      const state = await this.partition(sql, p)
      if (!state?.wanted) return []
      // All of one that is not held by the page comes anyway.
      if (!this.tables.get(p.table)!.def.paged) return places ?? []
      const head = headOf(state.ranges)
      const from = places ?? (head ? [{ before: head[0] }] : [])
      const wanted = new Set([...state.places, ...from.filter((x) => !reaches(state.ranges, x))].map((x) => JSON.stringify(x)))
      await sql('update mofu_partitions set places = ? where actor = ? and "table" = ? and "partition" = ?', [`[${[...wanted]}]`, p.actor, p.table, state.partition])
      return from
    })
  }
  /** Its rows leave the device, and nothing is said to the actor. What was written to them is still sent. */
  unwant(p: Part): Promise<void> {
    const t = this.tables.get(p.table)!
    if (!t.def.partitionBy) throw new Error(`"${p.table}" is not partitioned, and every device has the newest of it`)
    const partition = JSON.stringify(p.partition)
    return this.quietly(async (sql) => {
      await sql('delete from mofu_partitions where actor = ? and "table" = ? and "partition" = ?', [p.actor, p.table, partition])
      // Those the app sees, and those it has deleted and the actor has not.
      const keys = [...(await sql(t.keysIn, [p.actor, partition])), ...(await sql(`select distinct op -> '$.key' as k from mofu_outbox where actor = ? and "table" = ?`, [p.actor, p.table]))].map((r) => r.k as string)
      await this.work(sql, p.actor, (of) => (of !== t ? undefined : { keys: [...new Set(keys)].map((k) => JSON.parse(k) as Key), change: (held) => {
        for (const [k, row] of held) if (row && t.partitionOf(row.values) === partition) held.set(k, null)
      } }))
    })
  }
  /** What is held of a partition, the oldest first. */
  ranges(p: Part): Promise<Ranges> {
    return this.db.transaction(async (sql) => (await this.partition(sql, p))?.ranges ?? [])
  }
  /** Whether its head is held, and what was wanted at these places has come. It is so too where it was let go of: nothing more will. */
  has(p: Part, places: Place[]): Promise<boolean> {
    return this.db.transaction(async (sql) => {
      const state = await this.partition(sql, p)
      if (!state?.wanted) return true
      if (!this.tables.get(p.table)!.def.paged) return due(state, false).length === 0
      const waiting = new Set(state.places.map((x) => JSON.stringify(x)))
      return !!headOf(state.ranges) && !places.some((x) => waiting.has(JSON.stringify(x)))
    })
  }
  /** Rows by their keys. Those that are held already are not asked for. */
  fetch(actor: string, table: string, keys: Key[]): Promise<void> {
    const t = this.tables.get(table)!
    if (t.parent) throw new Error(`"${table}" comes with the rows it follows, and is not asked for`)
    return this.db.transaction(async (sql) => {
      if (!t.asked) return
      await this.know(sql, actor)
      await sql(t.ask, [actor, JSON.stringify(keys)])
    })
  }
  /** Whether each of these has come, or was found not to be there. */
  fetched(actor: string, table: string, keys: Key[]): Promise<boolean> {
    return this.db.transaction(async (sql) => (await sql('select 1 from mofu_asked where actor = ? and "table" = ? and "key" in (select value from json_each(?)) limit 1', [actor, table, JSON.stringify(keys)])).length === 0)
  }

  /** What is wanted and not held, and was not asked for on this connection. */
  asks(session: Session): Promise<Ask[]> {
    if (!session.caughtUp) return Promise.resolve([])
    const tables = [...this.tables.values()].filter((t) => t.asked)
    if (tables.length === 0) return Promise.resolve([])
    return this.db.transaction(async (sql) => {
      const what = (a: Ask) => ('keys' in a ? a.table : `${a.table} ${JSON.stringify([a.partition, a.before, a.after])}`)
      const waiting = new Set([...session.asked.values()].map(what))
      const asks: Ask[] = []
      const ask = (a: Ask) => {
        if (waiting.has(what(a))) return
        session.asked.set(a.request, a)
        asks.push(a)
      }
      for (const t of tables) {
        const table = t.def.name
        for (const p of await this.partitions(sql, session.actor, t)) {
          if (p.wanted) for (const next of due(p, t.def.paged)) ask({ type: 'ask', request: session.requests++, table, partition: JSON.parse(p.partition) as Value, ...next })
        }
        const keys = (await sql('select "key" from mofu_asked where actor = ? and "table" = ? limit ?', [session.actor, table, KEYS])).map((r) => JSON.parse(r.key as string) as Key)
        if (keys.length > 0) ask({ type: 'ask', request: session.requests++, table, keys })
      }
      return asks
    })
  }

  /**
   * What was asked for. As of the cursor it is taken in, and every later change comes after it. As of a later version, which
   * it is where the actor is sending parts, it is kept aside for the changes that bring the device there.
   */
  async page(session: Session, page: Page): Promise<void> {
    const ask = session.asked.get(page.request)
    if (!ask) return
    await this.quietly(async (sql) => {
      const { cursor } = await this.state(sql, session.actor)
      if (page.version < cursor!) throw new OutOfStep(`a page as of ${page.version} reached a device at ${cursor}`)
      if (page.version > cursor!) session.pages.push({ ask, page })
      else await this.include(sql, session, { ask, page }, cursor!)
    })
  }
  /**
   * Takes in a page, at a cursor that is no later than it. A row that arrived since the cursor is left out, as it may have gone again
   * and the changes to come would not say so; if it is still there, they have it.
   */
  private async include(sql: Run, session: Session, { ask, page }: Aside, cursor: number): Promise<void> {
    session.asked.delete(page.request)
    const { actor } = session
    const at = { actor, table: ask.table }
    if ('keys' in ask) {
      const keys = [...page.rows.map((r) => r.key), ...(page.gone ?? [])]
      await sql('delete from mofu_asked where actor = ? and "table" = ? and "key" in (select value from json_each(?))', [actor, at.table, JSON.stringify(keys)])
    } else if (!(await this.partition(sql, { ...at, partition: ask.partition }))?.wanted) return
    for (const [partition, ranges] of Map.groupBy(page.ranges, (r) => r.partition)) {
      const was = await this.partition(sql, { ...at, partition })
      const now = join([...(was?.ranges ?? []), ...ranges.map((r): Ranges[number] => [r.after, r.through ?? null])])
      const places = (was?.places ?? []).filter((x) => !reaches(now, x))
      await sql('insert into mofu_partitions values (?, ?, ?, 0, ?, ?) on conflict do update set places = excluded.places, ranges = excluded.ranges', [actor, at.table, JSON.stringify(partition), JSON.stringify(places), JSON.stringify(now)])
    }
    const rows = Map.groupBy(page.rows.filter((r) => r.arrival <= cursor), (r) => r.table)
    await this.work(sql, actor, (t) => {
      const of = rows.get(t.def.name)
      return of && { keys: of.map((r) => r.key), change: (held) => of.forEach((r) => held.set(mapKey(r.key), confirm(null, r))) }
    })
  }

  private async partitions(sql: Run, actor: string, t: Table) {
    return ((await sql('select * from mofu_partitions where actor = ? and "table" = ?', [actor, t.def.name])) as Partition[]).map(parsed)
  }
  private async partition(sql: Run, p: Part) {
    const [found] = (await sql('select * from mofu_partitions where actor = ? and "table" = ? and "partition" = ?', [p.actor, p.table, JSON.stringify(p.partition)])) as Partition[]
    return found && parsed(found)
  }
  private mark(sql: Run, p: Part) {
    return sql(`insert into mofu_partitions values (?, ?, ?, 1, '[]', '[]') on conflict do update set wanted = 1`, [p.actor, p.table, JSON.stringify(p.partition)])
  }

  // ---- what ends ----

  /** Continuity with the actor is lost: the outbox is emptied and handed back. What was in flight may have been applied; the rest was never sent. */
  private async reset(sql: Run, a: State, all = false, before: TableDefinition[] = []): Promise<void> {
    const ops = (await sql('select seq, "table", op from mofu_outbox where actor = ? order by seq', [a.name])).map(operation)
    await sql('delete from mofu_outbox where actor = ?', [a.name])
    await this.work(sql, a.name, (t) => ({ keys: ops.filter((o) => o.table === t.def.name).map((o) => o.key) }))
    await this.keep(sql, a.name, ops, (op) => ({ result: all || (a.sent !== null && op.seq <= a.sent) ? 'removed' : 'reset' }), before)
    a.sent = null
    await sql('update mofu_actors set sent = null where name = ?', [a.name])
  }
  /**
   * The outcomes of operations are kept for the app in the transaction that takes them out of the outbox, so that neither is without the other.
   * It is written as the app will be told it: by then its tables may be others. `before` has those of the build before.
   */
  private async keep(sql: Run, actor: string, ops: Operation[], of: (op: Operation) => { result: ChangeResult | 'removed' | 'reset'; reason?: string }, before: TableDefinition[] = []) {
    for (const op of ops) {
      const { result, reason } = of(op)
      if (result === 'applied') continue
      const names = (this.tables.get(op.table)?.def ?? before.find((t) => t.name === op.table))!.key
      const outcome: Omit<OperationOutcome, 'id'> = {
        actor, table: op.table, key: Object.fromEntries(names.map((c, i) => [c, op.key[i]!])), change: op.kind, values: written(op),
        outcome: result === 'rejected' ? { kind: result, ...(reason !== undefined && { reason }) } : { kind: result },
      }
      await sql('insert into mofu_outcomes values (?, ?)', [op.seq, JSON.stringify(outcome)])
    }
  }

  /** The database goes on as a new client. What was not confirmed may have been sent by the database it came from, so none is sent again. */
  async startAsNewClient(client: string): Promise<void> {
    await this.quietly(async (sql) => {
      for (const a of (await sql('select * from mofu_actors')) as State[]) await this.reset(sql, a, true)
      await sql('update mofu_actors set cursor = null')
      await sql('update mofu_client set client = ?', [client])
    })
    this.client = client
  }

  /** The rows of an actor leave the device. Where something has not been answered it says no and changes nothing, but with `discard`. */
  letGo(actor: string, discard: boolean): Promise<boolean> {
    return this.quietly(async (sql) => {
      const [a] = (await sql('select * from mofu_actors where name = ?', [actor])) as State[]
      if (!a) return true
      const [waiting] = await sql('select 1 from mofu_outbox where actor = ? limit 1', [actor])
      if (waiting && !discard) return false
      await this.reset(sql, a)
      for (const t of this.tables.values()) await sql(`delete from "${t.def.name.replaceAll('"', '""')}" where "${t.def.actor.replaceAll('"', '""')}" = ?`, [actor])
      for (const kept of ['mofu_rows', 'mofu_partitions', 'mofu_asked']) await sql(`delete from ${kept} where actor = ?`, [actor])
      await sql('delete from mofu_actors where name = ?', [actor])
      return true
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

  /** The outcomes of operations that were not applied, which the app has not yet dealt with, in the order it made them. */
  outcomes(): Promise<OperationOutcome[]> {
    return this.db.transaction(async (sql) => (await sql('select id, outcome from mofu_outcomes order by id')).map((r) => ({ id: r.id as number, ...(JSON.parse(r.outcome as string) as Omit<OperationOutcome, 'id'>) })))
  }
  /** The app has dealt with it. */
  async dealtWith(id: number): Promise<void> {
    await this.db.transaction((sql) => sql('delete from mofu_outcomes where id = ?', [id]))
  }

  /** The actors with something not answered, and the last seq of each. */
  pending(): Promise<Map<string, { first: number; last: number }>> {
    return this.db.transaction(async (sql) => new Map((await sql('select actor, min(seq) as first, max(seq) as last from mofu_outbox group by actor order by actor')).map((r) => [r.actor as string, { first: r.first as number, last: r.last as number }])))
  }

  /** What is kept of an actor begins, where there is nothing. */
  private know(sql: Run, actor: string) {
    return sql('insert into mofu_actors (name, last_batch) select ?, seq from mofu_client where not exists (select 1 from mofu_actors where name = ?)', [actor, actor])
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
const written = (op: Operation): Values | null =>
  op.kind === 'delete' ? null : op.kind === 'insert' ? op.values : { ...Object.fromEntries(Object.entries(op.values ?? {}).map(([c, w]) => [c, w.value])), ...Object.fromEntries(Object.entries(op.amounts ?? {}).map(([c, w]) => [c, w.amount])) }
/** What `mofu_rows` has in its last column. `was` is the confirmed row of one the outbox names, with its values. */
type Kept = Pick<Row, 'gens' | 'versions' | 'restarted'> & { was?: Row | null }

/** Which rows of a table are looked at, and what is changed in them as confirmed, by key. */
type Work = { keys: Key[]; change?: (held: Map<string, Row | null>) => void }
/**
 * A row as it is looked at. `before` has it as it was kept: as confirmed, and as the app saw it, with its generations. Then it as
 * confirmed, the operations on it in the outbox, and what the app sees for that.
 */
type Looked = { key: Key; before: { was: Row | null; shown: Values | null; gens: string[]; known?: true }; was: Row | null; mine: Operation[]; row: Row | null; lives: Lives }

/** What of a partition is to be asked for: the newest, and what is at the places wanted. Of one that is not held by the page, that is all before the head. */
function due(p: { places: Place[]; ranges: Ranges }, paged: boolean): (Place | { before?: undefined })[] {
  const head = headOf(p.ranges)
  const on = paged ? p.places : head && head[0] > 0 ? [{ before: head[0] }] : []
  return head ? on : [{}, ...on]
}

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
