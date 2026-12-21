// What a device keeps in the app's own database, and what it does with a message (website/content/docs/spec). It knows of
// no socket. Its rules are the model's, which is run beside it.
//
// Built: tables held whole, by the partition and by the page, values, counters and documents, rows that follow others, many sync
// actors of several kinds.

import { adds, type Definition, type Manifest, type TableDefinition } from '@mofu-sync/definition'
import type { Merged } from '@mofu-sync/definition/merge'
import type { Ask, Change, ChangeResult, Changes, Hello, Key, Operation, Own, Page, Push, Value, Welcome } from '@mofu-sync/server'
import { OutOfStep, confirm, join, mapKey, reaches, visible, type Lives, type Place, type Ranges, type Row } from './rows.ts'
import { Table, toHex, type SyncedTable } from './table.ts'

export type Pending = Map<string, { first: number; last: number }>
export type Run = (query: string, params?: unknown[]) => Promise<Record<string, unknown>[]>
export type Transactions<X = unknown> = {
  /**
   * Statements run as one transaction, on the database the app writes through. Where `body` throws, none is kept. `tx` is that
   * transaction as the app writes through it, for what the app itself writes in it (`atomic`).
   */
  transaction<T>(body: (sql: Run, tx: X) => Promise<T>): Promise<T>
}

/** What came of an operation of the app's that was not applied. The row is already as the server has it. */
export type OperationOutcome = {
  /** Of this database alone, and never given again: of two that name one row, the greater is of the later write. */
  id: number
  /** Its kind and its id: `workspace/3f9c`. */
  actor: string
  table: string
  key: Values
  change: Operation['kind']
  /** What it wrote, by column, and for a counter of an update what it added; of a document what the server had not; null for a delete. Bytes are hex. */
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
  /** Pages as of a later version than the cursor, for the changes that bring it there. */
  pages: Aside[]
  /** It has a part, and not the last: the parts are kept in `mofu_aside` until the last has come. */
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
/** An attachment made here, and how far it is sent: the upload it was last told, and the mark of each part storage has taken. */
export type Sending = {
  id: string
  size: number
  type: string
  state: 'unsent' | 'tooLarge' | 'idTaken'
  upload: string | null
  marks: (string | null)[]
}

/** Another has this database's client id, or the database was set back: the actor has applied what it never sent. */
export class ClientUnconfirmed extends Error {}

type State = {
  name: string
  id: string | null
  cursor: number | null
  seen: number
  synced_identity: string | null
  sent: number | null
  last_batch: number
  own: string
}
/** The versions a batch took, after one and through another, and the last operation there was as it was confirmed: what waits of those up to it was made knowing of them. */
type Known = [after: number, version: number, made: number]

/**
 * A partition this device has rows of, or is to have. What is held by a screen is not written here: that is known of those that are open. `at` is when it last was. `ranges` has those here, and `places` those the app wants to read on from and that
 * have not come. What is to be asked for follows from these alone, whenever it is looked at and by whom.
 */
type Partition = { actor: string; table: string; partition: string; at: number; places: string; ranges: string }
const parsed = (p: Partition) => ({ ...p, places: JSON.parse(p.places) as Place[], ranges: JSON.parse(p.ranges) as Ranges })
const headOf = (ranges: Ranges) => ranges.find(([, through]) => through === null)

/** How many rows are asked for by key at once. */
const KEYS = 500
/** How large a batch is let grow, as text. */
const BATCH = 1_000_000

/** The database is another person's. Nothing of it was changed, and the app's migrations were not run on it. */
export class AnotherIdentityError extends Error {}

const utf8 = new TextEncoder()

const kindOf = (actor: string) => actor.slice(0, actor.indexOf('/'))

export class Device {
  private db: Transactions
  private tables = new Map<string, Table>()
  /** By the kind of actor. */
  private definitions: Map<string, Definition>
  private identity: string
  private now: () => number
  /** How long the app's part of a transaction may take before it is said, in milliseconds. */
  private slow: number
  /** How many rows of a table are looked at and written together. More than that are taken in so many at a time. */
  private rowsAtOnce: number

  /** `identity` is whose the database is. `formats` are the libraries of the documents that are in it. */
  constructor(
    db: Transactions,
    options: {
      identity: string
      definitions: readonly Definition[]
      formats?: readonly Merged[]
      now?(): number
      rowsAtOnce?: number
      slow?: number
    },
  ) {
    this.now = options.now ?? Date.now
    this.slow = options.slow ?? 5000
    this.rowsAtOnce = options.rowsAtOnce ?? 1000
    this.db = db
    this.identity = options.identity
    this.definitions = new Map(options.definitions.map((d) => [d.manifest.actor, d]))
    if (this.definitions.size !== options.definitions.length) throw new Error('two definitions are of one kind of sync actor')
    const formats = new Map(options.formats?.map((f) => [f.format, f]))
    for (const {
      format,
      manifest: { actor, tables },
    } of options.definitions) {
      if (format !== 1) throw new Error(`the definition of "${actor}" is of a form this client was not built for`)
      const add = (def: TableDefinition): Table => {
        const there = this.tables.get(def.name)
        if (there?.def.actor === actor) return there
        if (there) throw new Error(`"${def.name}" is in the definitions of both "${there.def.actor}" and "${actor}"`)
        const parent = def.parent && add(tables.find((t) => t.name === def.parent!.table)!)
        const t = new Table({ ...def, actor }, formats)
        t.parent = parent
        parent?.followed.push(t)
        this.tables.set(def.name, t)
        return t
      }
      for (const t of tables) add(t)
    }
  }

  /**
   * Before the app's migrations. Where its tables are not as this database was last opened with, Mofu's triggers are taken away, for
   * they name those tables: what a migration writes is not recorded. `start` makes them again. `tables` says how they are.
   */
  prepare(tables: string, db = this.db, claim = false): Promise<void> {
    return db.transaction(async (sql) => {
      const storage = await sql("select name from sqlite_master where name in ('mofu_catalog', 'mofu_client')")
      if (storage.some((r) => r.name === 'mofu_catalog'))
        throw new Error('This database uses native Mofu storage. Open a separate file for TypeScript.')
      if (storage.length === 0) return
      if (claim && this.identity) await sql("update mofu_client set account = ? where account = ''", [this.identity])
      const [here] = await sql('select account, tables from mofu_client')
      // Nothing of one person's is sent, or shown through Mofu, as another's: and nothing is done to it for another.
      if (here && here.account !== this.identity)
        throw new AnotherIdentityError('this database is of another identity: open one of its own for each')
      if (here && here.tables !== tables)
        for (const { name } of await triggers(sql)) await sql(`drop trigger "${name.replaceAll('"', '""')}"`)
    })
  }

  /**
   * Makes Mofu's tables, and the triggers as the app's tables now are. `only` says whether a contract only adds to
   * the one the outbox was written under: where it does not, what is in the outbox would mean something else, and is handed back.
   */
  start(
    newClient: string,
    { tables = '', only = adds }: { tables?: string; only?: typeof adds } = {},
    db = this.db,
  ): Promise<void> {
    return db.transaction(async (sql) => {
      await sql(
        'create table if not exists mofu_client (one integer primary key check (one = 1), client text not null, account text not null, seq integer not null, quiet integer not null, manifests text not null, tables text not null)',
      )
      await sql(
        "create table if not exists mofu_actors (name text primary key not null, id text, cursor integer, seen integer not null default 0, synced_identity text, sent integer, last_batch integer not null, own text not null default '[]')",
      )
      // With a rowid: SQLite tells of no write to a table without one, and the app's queries read this.
      await sql(
        'create table if not exists mofu_rows (actor text not null, "table" text not null, "key" text not null, arrival integer, pending integer, mofu text not null, primary key (actor, "table", "key"))',
      )
      await sql('create index if not exists mofu_rows_pending on mofu_rows (actor, "table") where pending')
      await sql(
        'create table if not exists mofu_outbox (seq integer primary key, actor text not null, "table" text not null, "key" text not null, op text not null)',
      )
      await sql('create index if not exists mofu_outbox_key on mofu_outbox (actor, "table", "key")')
      // What is taken in is kept here until it is: the parts of a difference until its last, and within one table what is to be written after all that goes has gone.
      await sql(
        'create table if not exists mofu_aside (n integer primary key, actor text not null, "table" text not null, "key" text not null, change text not null)',
      )
      await sql('create index if not exists mofu_aside_key on mofu_aside (actor, "table", "key")')
      await sql('create table if not exists mofu_staged (n integer primary key, new integer not null, rows text not null)')
      // The transaction of the app's whose writes to one sync actor are applied all or none, while it is open: what its operations are marked with, and their bytes.
      await sql(
        'create table if not exists mofu_atomic (one integer primary key check (one = 1), id integer not null, actor text not null, bytes integer not null)',
      )
      // And the keys of the rows of the table being gone through, with those of the rows that came, went or are now others in the tables gone through before it.
      await sql('create table if not exists mofu_work (n integer primary key, "key" text not null unique)')
      await sql(
        'create table if not exists mofu_moved ("table" text not null, "key" text not null, ended integer not null, primary key ("table", "key")) without rowid',
      )
      await sql(
        'create table if not exists mofu_partitions (actor text not null, "table" text not null, "partition" text not null, at integer not null, places text not null, ranges text not null, primary key (actor, "table", "partition"))',
      )
      await sql(
        'create table if not exists mofu_asked (actor text not null, "table" text not null, "key" text not null, primary key (actor, "table", "key"))',
      )
      await sql('create table if not exists mofu_outcomes (id integer primary key, outcome text not null)')
      // The attachments whose bytes are in this device's store: those it made, with how far each is sent, and those it brought here.
      await sql(
        `create table if not exists mofu_files (actor text not null, id text not null, size integer not null, type text not null, made integer not null, state text not null, upload text, marks text not null default '[]', primary key (actor, id))`,
      )
      const manifests = Object.fromEntries([...this.definitions].map(([kind, d]) => [kind, d.manifest]))
      await sql('insert into mofu_client select 1, ?, ?, 0, 0, ?, ? where not exists (select 1 from mofu_client)', [
        newClient,
        this.identity,
        JSON.stringify(manifests),
        tables,
      ])
      const [here] = (await sql('select account, manifests from mofu_client')) as [{ account: string; manifests: string }]
      // `prepare` has refused the database of another. This is for one who calls `start` alone.
      if (here.account !== this.identity)
        throw new AnotherIdentityError('this database is of another identity: open one of its own for each')
      const there = new Map((await triggers(sql)).map((r) => [r.name, r.sql]))
      for (const t of this.tables.values()) {
        const [unknown] = await sql(t.unknown)
        if (unknown)
          throw new Error(
            `"${t.def.name}" has rows from before it was synced that already name a sync actor, and they would never be sent: leave "${t.def.actor}" null in them, and set it once mofu() has returned`,
          )
        for (const { name, sql: made } of t.triggers) {
          if (there.get(name)?.toLowerCase() !== made.toLowerCase()) {
            await sql(`drop trigger if exists "${name.replaceAll('"', '""')}"`)
            await sql(made)
          }
          there.delete(name)
        }
      }
      for (const name of there.keys()) await sql(`drop trigger "${name.replaceAll('"', '""')}"`)
      for (const [kind, was] of Object.entries(JSON.parse(here.manifests) as Record<string, Manifest>))
        await this.renew(sql, kind, was, only)
      await sql('update mofu_client set manifests = ?, tables = ?', [JSON.stringify(manifests), tables])
    })
  }
  /** What is kept of the actors of a kind, where its contract is another than it was, or is no more. */
  private async renew(sql: Run, kind: string, was: Manifest, only: typeof adds) {
    const now = this.definitions.get(kind)?.manifest
    if (JSON.stringify(was) === JSON.stringify(now)) return
    const actors = ((await sql('select * from mofu_actors')) as State[]).filter((a) => kindOf(a.name) === kind)
    if (!now || !only(was, now))
      await hush(sql, async () => {
        for (const a of actors) await this.reset(sql, a, false, was.tables)
        // A table that began or ceased to be partitioned has no partition it had.
        for (const t of now?.tables ?? [])
          await sql(`delete from mofu_partitions where "table" = ? and ("partition" = 'null') = ?`, [t.name, t.partitionBy ? 1 : 0])
      })
    for (const { name } of actors) {
      // Columns the build before did not know must arrive.
      if (now) await this.forgetCursor(sql, name)
      else await this.forget(sql, name)
    }
  }

  // ---- a connection ----

  open(actor: string): Promise<{ session: Session; hello: Hello }> {
    return this.db.transaction(async (sql) => {
      await this.know(sql, actor)
      const a = await this.state(sql, actor)
      // The parts of a difference whose last never came, on a connection before this.
      await sql('delete from mofu_aside where actor = ?', [actor])
      // Another tab may have gone on as a new one.
      const [{ client }] = (await sql('select client from mofu_client')) as [{ client: string }]
      return {
        session: { actor, pages: [], inParts: false, caughtUp: false, pushed: false, asked: new Map(), requests: 0 },
        hello: {
          type: 'hello',
          contract: this.definitions.get(kindOf(actor))!.digest,
          client: client as string,
          account: this.identity,
          actor: a.id,
          cursor: a.cursor,
          syncedIdentity: a.synced_identity,
        },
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
      if (a.sent !== null) {
        // As it was sent.
        for (const r of await sql('select seq, "table", op from mofu_outbox where actor = ? and seq <= ? order by seq', [
          a.name,
          a.sent,
        ])) {
          const { sent, ...op } = operation(r) as Operation & { sent?: Record<string, { payload: string }> }
          ops.push(sent ? ({ ...op, payloads: sent } as Operation) : op)
        }
      } else {
        // As many as one message may hold, and one at least. What a document has to send is known once it is worked out.
        const some = await sql(
          'select seq, "table", op from (select *, sum(length(op)) over (order by seq) - length(op) as before from mofu_outbox where actor = ?) where before < ? order by seq',
          [a.name, BATCH],
        )
        if (some.length === 0) return undefined
        ops.push(
          ...some.map((r) => {
            const { sent, ...op } = operation(r) as Operation & { sent?: unknown }
            return op as Operation
          }),
        )
        const merging = new Set(
          ops.filter((op) => op.kind === 'update' && Object.keys(op.payloads ?? {}).length > 0).map((op) => op.seq),
        )
        await this.write(sql, a.name, ops)
        let bytes = 0
        const fits = ops.findIndex(
          (op, i) => (bytes += utf8.encode(JSON.stringify(this.tables.get(op.table)!.said(op))).length) > BATCH && i > 0,
        )
        // The operations of one atomic transaction go in one batch. Where not all of them have room after others, they wait for the
        // next; and they are no more than a batch may hold, so the first of a batch are sent whole.
        const { atomic } = ops[(fits > 0 ? fits : ops.length) - 1]!
        const from = ops.findIndex((op) => op.atomic !== undefined && op.atomic === atomic)
        const cut =
          atomic !== undefined &&
          (fits > 0
            ? ops[fits]!.atomic === atomic
            : (
                await sql(`select 1 from mofu_outbox where actor = ? and seq > ? and op ->> '$.atomic' = ? limit 1`, [
                  a.name,
                  ops.at(-1)!.seq,
                  atomic,
                ])
              ).length > 0)
        if (cut && from > 0) ops.length = from
        else if (cut) ops.length = ops.findLastIndex((op) => op.atomic === atomic) + 1
        else if (fits > 0) ops.length = fits
        a.sent = ops.at(-1)!.seq
        // What a document sends is fixed as it is first sent, and the batch is sent again the same. What is written after is another operation.
        for (const op of ops)
          if (op.kind === 'update' && merging.has(op.seq))
            await sql(`update mofu_outbox set op = json_set(op, '$.sent', json(?)) where seq = ?`, [
              JSON.stringify(op.payloads),
              op.seq,
            ])
        // Written before it is sent, so that it is this batch that is sent again.
        await sql('update mofu_actors set sent = ?, last_batch = ? where name = ?', [a.sent, a.sent, a.name])
      }
      session.pushed = true
      return {
        type: 'push',
        batch: a.sent,
        ops: ops.map((op) => this.tables.get(op.table)!.said(op)),
        own: (JSON.parse(a.own) as Known[]).map(([after, version]): Own[number] => [after, version]),
      } satisfies Push
    })
  }

  /**
   * What the app writes in `body` to the rows of one sync actor is applied by it all or none. The writes are the app's own, made
   * through `tx`, in one transaction with the marks that say so. One asked for inside another waits for it to end, and so for ever:
   * nothing here tells that from two asked for at one time.
   */
  atomic<T>(actor: string, body: (tx: any) => Promise<T>): Promise<T> {
    return this.db.transaction(async (sql, tx) => {
      await sql('insert into mofu_atomic select 1, seq + 1, ?, 0 from mofu_client', [actor])
      const made = await this.app('atomic()', body(tx))
      await sql('delete from mofu_atomic')
      return made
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
    // A difference in parts is as large as the actor's tables may be: its parts are kept in the database, and not in memory.
    if (m.more || session.inParts) {
      const rows = m.changes.map((c) => [c.table, mapKey(c.key), JSON.stringify(c)])
      await this.db.transaction((sql) =>
        sql(
          'insert into mofu_aside (actor, "table", "key", change) select ?, value ->> 0, value ->> 1, value ->> 2 from json_each(?)',
          [session.actor, JSON.stringify(rows)],
        ),
      )
      session.inParts = true
      if (m.more) return false
    }
    const changes = session.inParts ? null : m.changes.map((c) => this.arrived(c))
    await this.quietly((sql) => this.take(sql, session, changes, m))
    session.inParts = false
    if (m.caughtUp) session.caughtUp = true
    return true
  }
  private arrived<C extends Change>(c: C): C {
    return 'values' in c ? { ...c, values: this.tables.get(c.table)!.arrived(c.values) } : c
  }
  /** `changes` is none where they came in parts: they are then read from where they were kept, a table at a time and some rows at a time. */
  private async take(sql: Run, session: Session, changes: Change[] | null, m: Changes): Promise<void> {
    const a = await this.state(sql, session.actor)
    const whole = m.after === undefined
    const { id: first, synced_identity: was } = a
    if (whole) {
      // Another actor than the one synced with: what was made on the rows of the old is not sent to the new.
      if (a.id !== null && a.id !== session.welcome!.actor) {
        await this.reset(sql, a)
        // What this device made and still has, the new one does not: it is not stored.
        await sql(`update mofu_files set state = 'unsent', upload = null, marks = '[]' where actor = ? and made = 1`, [a.name])
        a.seen = 0
        // Places are versions of the old one's, and the new counts its own.
        await sql(`update mofu_partitions set places = '[]' where actor = ?`, [a.name])
      }
      a.id = session.welcome!.actor
      a.synced_identity = session.welcome!.identity
    } else if (m.after !== a.cursor) throw new OutOfStep(`a message after ${m.after} reached a device at ${a.cursor}`)

    const anew = whole && was !== null && was !== a.synced_identity && a.id === first
    const through = m.batch?.number ?? 0
    const leaving = m.batch
      ? (await sql('select seq, "table", op from mofu_outbox where actor = ? and seq <= ? order by seq', [a.name, through])).map(
          operation,
        )
      : []
    const results = new Map((m.results ?? []).map(([seq, result, reason]) => [seq, { result, reason }]))
    const of = (op: Operation) => results.get(op.seq) ?? { result: 'removed' as const }
    await this.write(
      sql,
      a.name,
      leaving.filter((op) => of(op).result !== 'applied'),
    )
    await this.keep(sql, a.name, leaving, of)
    if (leaving.length > 0) await sql('delete from mofu_outbox where actor = ? and seq <= ?', [a.name, through])
    if (m.batch && a.sent !== null && a.sent <= through) {
      a.sent = null
      // What is left was made on top of what the batch wrote, whether or not its rows are here. What is written from now on is made on the rows as they are.
      const [{ last, first }] = (await sql(
        'select (select seq from mofu_client) as last, (select min(seq) from mofu_outbox where actor = ?) as first',
        [a.name],
      )) as [{ last: number; first: number | null }]
      const own: Known[] = [...JSON.parse(a.own), [m.batch.after, m.batch.version, last]]
      a.own = JSON.stringify(own.filter(([, , made]) => first !== null && first <= made))
    }

    const byTable = (of: { table: string }[]) => Map.groupBy(of, (x) => x.table) as Map<string, any[]>
    const [sent, left] = [byTable(changes ?? []) as Map<string, Change[]>, byTable(leaving) as Map<string, Operation[]>]
    if (whole) {
      await sql(`update mofu_partitions set ranges = '[]' where actor = ?`, [a.name])
    }
    // Pages of no later than this are taken in before the changes, which say what has come of their rows since.
    const from = a.cursor
    for (const p of session.pages.splice(0)) {
      if (p.page.version > m.version) session.pages.push(p)
      else await this.include(sql, session, p, from!)
    }
    await this.work(sql, a.name, async (t) => {
      const arriving = Map.groupBy(sent.get(t.def.name) ?? [], (c) => mapKey(c.key))
      let ranges: Map<Value, Ranges> | undefined
      const keys = [...(sent.get(t.def.name) ?? []), ...(left.get(t.def.name) ?? [])].map((x) => x.key)
      // What came in parts, and where all of the actor's rows came, every row held: named by what reads them, and never held here together.
      const more = async () => {
        if (!changes)
          await sql(
            'insert or ignore into mofu_work ("key") select distinct "key" from mofu_aside where actor = ? and "table" = ?',
            [a.name, t.def.name],
          )
        if (!whole) return
        for (const all of [t.keys, t.aside]) await sql(`insert or ignore into mofu_work ("key") ${all}`, [a.name])
        await sql(`insert or ignore into mofu_work ("key") select op -> '$.key' from mofu_outbox where actor = ? and "table" = ?`, [
          a.name,
          t.def.name,
        ])
      }
      return {
        keys,
        more: changes && !whole ? undefined : more,
        change: async (held) => {
          if (whole) for (const k of held.keys()) held.set(k, null)
          if (t.asked) ranges ??= new Map((await this.partitions(sql, a.name, t)).map((p) => [p.partition, p.ranges]))
          // Those of the rows looked at now, each row's in the order they came.
          const of = changes
            ? [...held.keys()].flatMap((k) => arriving.get(k) ?? [])
            : (
                await sql(
                  'select change from mofu_aside where actor = ? and "table" = ? and "key" in (select value from json_each(?)) order by n',
                  [a.name, t.def.name, JSON.stringify([...held.keys()])],
                )
              ).map((r) => this.arrived(JSON.parse(r.change as string) as Change))
          for (const c of of) {
            const row = held.get(mapKey(c.key)) ?? null
            // The actor does not know what is held of these, and sends what changed in all of them.
            if (
              (t.asked || t.parent) &&
              !(c.kind === 'insert'
                ? !t.asked ||
                  ranges!
                    .get(t.partitionOf(c.values))
                    ?.some(([after, through]) => c.arrival > after && (through === null || c.arrival <= through))
                : row?.gens.includes(c.gen))
            )
              continue
            held.set(mapKey(c.key), confirm(row, c, t))
          }
        },
      }
    })
    // Let in anew, as another member than before: what was written as the one before is not sent. What the actor had applied of it was
    // told above, so none of the rest was.
    if (anew) {
      a.sent = null
      await this.reset(sql, a)
    }
    await sql('update mofu_actors set id = ?, cursor = ?, seen = ?, synced_identity = ?, sent = ?, own = ? where name = ?', [
      a.id,
      m.version,
      Math.max(a.seen, m.version),
      a.synced_identity,
      a.sent,
      a.own,
      a.name,
    ])
    if (!changes) await sql('delete from mofu_aside where actor = ?', [a.name])
  }

  /**
   * Changes the confirmed rows, and writes what the app then sees of them. `of` says of a table which rows are looked at and what is
   * changed. The tables are in the order in which they follow each other: what becomes of a row becomes of those that follow
   * it.
   */
  private async work(sql: Run, actor: string, of: (t: Table) => Promise<Work | undefined> | Work | undefined) {
    /**
     * The tables of which rows came, went, or are now others under their keys: to the app, or as confirmed. Which rows, `mofu_moved`
     * says, and the keys of the table gone through are in `mofu_work`: a table of any size is gone through with the room of a few rows.
     */
    const moved = new Set<Table>()
    for (const t of this.tables.values()) {
      if (t.def.actor !== kindOf(actor)) continue
      const { keys: named = [], more, change } = (await of(t)) ?? {}
      const from = t.parent && moved.has(t.parent) ? t.parent : undefined
      if (named.length === 0 && !more && !from) continue
      if (named.length > 0)
        await sql('insert or ignore into mofu_work ("key") select value from json_each(?)', [JSON.stringify(named.map(mapKey))])
      await more?.()
      if (from) await sql(`insert or ignore into mofu_work ("key") ${t.following}`, [actor, from.def.name])
      const [{ count }] = (await sql('select count(*) as count from mofu_work')) as [{ count: number }]
      // So many rows at a time. What is written of them waits until all that goes has gone, as it does where they are looked at together.
      const staged = count > this.rowsAtOnce
      for (let n = 0; ;) {
        const page = await sql('select n, "key" as k from mofu_work where n > ? order by n limit ?', [n, this.rowsAtOnce])
        if (page.length === 0) break
        n = page.at(-1)!.n as number
        const all = page.map((r) => JSON.parse(r.k as string) as Key)
        // A key is gone through once, however SQLite wrote it: one written another way than it is here is put after the rest, as it is here.
        const other = all.filter((k, i) => mapKey(k) !== page[i]!.k)
        if (other.length > 0)
          await sql('insert or ignore into mofu_work ("key") select value from json_each(?)', [JSON.stringify(other.map(mapKey))])
        const keys = all.filter((k, i) => mapKey(k) === page[i]!.k)
        if (keys.length === 0) continue
        const rows = await this.look(sql, actor, t, keys, async (held) => {
          // What followed a row that is no more is no more.
          const parents = from ? [...held.values()].flatMap((row) => (row ? [mapKey(t.parentOf(row.values))] : [])) : []
          const ended = new Set(
            parents.length === 0
              ? []
              : (
                  await sql(
                    'select "key" as k from mofu_moved where "table" = ? and ended and "key" in (select value from json_each(?))',
                    [from!.def.name, JSON.stringify(parents)],
                  )
                ).map((r) => r.k as string),
          )
          if (ended.size > 0) for (const [k, row] of held) if (row && ended.has(mapKey(t.parentOf(row.values)))) held.set(k, null)
          await change?.(held)
        })
        await this.show(sql, actor, t, rows, staged)
        if (t.followed.length === 0) continue
        const ended = new Set(rows.filter((r) => r.before.was && !r.was?.gens.includes(r.before.was.gens[0]!)))
        const went = rows
          .filter((r) => mapKey(r.before.gens) !== mapKey(r.row?.gens ?? []) || ended.has(r))
          .map((r) => [mapKey(r.key), ended.has(r) ? 1 : 0])
        if (went.length === 0) continue
        await sql('insert into mofu_moved ("table", "key", ended) select ?, value ->> 0, value ->> 1 from json_each(?)', [
          t.def.name,
          JSON.stringify(went),
        ])
        moved.add(t)
      }
      await sql('delete from mofu_work')
      if (staged) {
        for (const [isNew, write] of [
          [0, (rows: string) => sql(t.update, [rows, actor])],
          [1, (rows: string) => sql(t.insert, [actor, rows])],
        ] as const) {
          for (let n = 0; ;) {
            const [next] = await sql('select n, rows from mofu_staged where new = ? and n > ? order by n limit 1', [isNew, n])
            if (!next) break
            await write(next.rows as string)
            n = next.n as number
          }
        }
        await sql('delete from mofu_staged')
      }
    }
    if (moved.size > 0) await sql('delete from mofu_moved')
  }
  /** Reads some rows as confirmed, lets them be changed, and works out what the app then sees of them. */
  private async look(sql: Run, actor: string, t: Table, keys: Key[], change?: Work['change']): Promise<Looked[]> {
    const rows = new Map(
      keys.map((key) => [
        mapKey(key),
        { key, before: { was: null, shown: null, gens: [], restarted: {} }, was: null, mine: [], row: null, lives: [] } as Looked,
      ]),
    )
    const given = JSON.stringify([...rows.values()].map((r) => r.key))
    const all = [...rows.values()]
    for (const r of await sql(t.read, [given, actor, actor])) {
      if (r.mofu === null) continue
      const kept = JSON.parse(r.mofu as string) as Kept
      const shown = kept.gens.length > 0 ? Object.fromEntries(t.columns.map((c, i) => [c, seen(r[`c${i}`])])) : null
      const was = r.pending
        ? kept.was!
        : { gens: kept.gens, versions: kept.versions, restarted: kept.restarted, arrival: r.arrival as number, values: shown! }
      all[r.i as number]!.before = { was, shown, gens: kept.gens, restarted: kept.restarted, known: true }
    }
    const held = new Map([...rows].map(([k, r]) => [k, r.before.was]))
    await change?.(held)
    for (const r of await sql(t.operations, [actor, given])) {
      const op = operation({ ...r, table: t.def.name })
      const row = rows.get(mapKey(op.key))!
      row.mine.push(op)
      // Of a document it says only that it was written. What was is in the app's table, or was put by as it went from there.
      if (op.kind === 'update')
        for (const [c, w] of Object.entries(op.payloads ?? {})) {
          if (t.merging.has(c) && ofOne(op, c, row.before))
            w.payload = t.join(c, w.payload ?? null, row.before.shown![c]!) as string
        }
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
      // What the app saw of the confirmed row has that row's document in it, and is not merged with it again.
      const { shown, was: last } = r.before
      const over = last?.gens.some((g) => r.before.gens.includes(g))
      const join = (c: string, held: Value, document: Value) =>
        over && document === shown![c] && held === last!.values[c] && r.before.restarted[c] === last!.restarted[c]
          ? document
          : t.join(c, held, document)
      Object.assign(r, visible(r.was, r.mine, Object.assign(Object.create(t) as Table, { join }), parents))
    }
    return all
  }
  /** Writes what the app sees of some rows where it is another than before, and what is kept of them. */
  private async show(sql: Run, actor: string, t: Table, rows: Looked[], staged = false) {
    const out = { insert: [] as Value[][], update: [] as Value[][], delete: [] as Key[], keep: [] as object[], forget: [] as Key[] }
    for (const { key, before, was, mine, row } of rows) {
      for (const op of mine)
        if (op.kind === 'update')
          for (const [c, w] of Object.entries(op.payloads ?? {})) {
            // The app's document goes from its table, and the operation is still to be sent, or handed back.
            if (w.payload && ofOne(op, c, before) && !ofOne(op, c, row))
              await sql(`update mofu_outbox set op = json_set(op, ?, ?) where seq = ?`, [
                `$.payloads.${JSON.stringify(c)}.payload`,
                w.payload,
                op.seq,
              ])
          }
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
      out.keep.push({
        k: key,
        a: row?.arrival ?? null,
        p: apart ? 1 : null,
        m: { gens, versions, restarted, ...(apart && { was }) } satisfies Kept,
      })
    }
    // What goes, goes first: another row may take its place in an index of the app's.
    if (out.delete.length > 0) await sql(t.delete, [actor, JSON.stringify(out.delete)])
    if (staged) {
      for (const [isNew, rows] of [
        [0, out.update],
        [1, out.insert],
      ] as const)
        if (rows.length > 0) await sql('insert into mofu_staged (new, rows) values (?, ?)', [isNew, JSON.stringify(rows)])
    } else {
      if (out.update.length > 0) await sql(t.update, [JSON.stringify(out.update), actor])
      if (out.insert.length > 0) await sql(t.insert, [actor, JSON.stringify(out.insert)])
    }
    if (out.forget.length > 0) await sql(t.forget, [actor, JSON.stringify(out.forget)])
    if (out.keep.length > 0) await sql(t.keep, [actor, JSON.stringify(out.keep)])
  }

  /** Writes into operations what they add to a document: what the app's has, and the confirmed one has not. */
  private async write(sql: Run, actor: string, ops: Operation[]) {
    const merges = ops.filter((op) => op.kind === 'update' && Object.keys(op.payloads ?? {}).length > 0) as Extract<
      Operation,
      { kind: 'update' }
    >[]
    for (const [name, of] of Map.groupBy(merges, (op) => op.table)) {
      const t = this.tables.get(name)
      const rows = new Map(
        t &&
          (
            await this.look(
              sql,
              actor,
              t,
              of.map((op) => op.key),
            )
          ).map((r) => [mapKey(r.key), r]),
      )
      for (const op of of) {
        const row = rows.get(mapKey(op.key))
        const { payloads } = (row?.mine.find((o) => o.seq === op.seq) ?? op) as typeof op
        op.payloads = Object.fromEntries(
          Object.entries(payloads!).flatMap(([c, w]) => {
            const held = row?.was?.gens.includes(op.gen) ? row.was.values[c]! : null
            return t?.merging.has(c) && w.payload ? [[c, { ...w, payload: t.diff(c, w.payload, held) }]] : []
          }),
        )
      }
    }
  }

  // ---- partitions and pages ----

  /** Somebody begins to hold these, holds them still, or no longer does: they are kept for a while from now. */
  touch(parts: Part[], now: number): Promise<void> {
    return this.db.transaction(async (sql) => {
      for (const p of parts) {
        await this.know(sql, p.actor)
        await sql(
          `insert into mofu_partitions values (?, ?, ?, ?, '[]', '[]') on conflict do update set at = max(at, excluded.at)`,
          [p.actor, p.table, JSON.stringify(p.partition), now],
        )
      }
    })
  }
  /** Where to read on from, where none is said: from where the head begins. Without a head it is the head that is waited for. */
  async before(p: Part): Promise<Place[]> {
    const head = headOf(await this.ranges(p))
    return head && this.tables.get(p.table)!.def.paged ? [{ before: head[0] }] : []
  }
  /** Whether its newest is here, and what is at these places. What is not is written down, to be asked for. Said again, it is the same. */
  read(p: Part, places: Place[], now: number): Promise<boolean> {
    return this.db.transaction(async (sql) => {
      const state = await this.partition(sql, p)
      const ranges = state?.ranges ?? []
      // All of one that is not held by the page comes anyway.
      if (!this.tables.get(p.table)!.def.paged) return due({ places: [], ranges }, false).length === 0
      const left = places.filter((x) => !reaches(ranges, x))
      const was = state?.places ?? []
      const all = [...new Set([...was, ...left].map((x) => JSON.stringify(x)))]
      if (all.length > was.length || !state) {
        await this.know(sql, p.actor)
        await sql(
          `insert into mofu_partitions values (?, ?, ?, ?, ?, '[]') on conflict do update set at = max(at, excluded.at), places = excluded.places`,
          [p.actor, p.table, JSON.stringify(p.partition), now, `[${all}]`],
        )
      }
      return !!headOf(ranges) && left.length === 0
    })
  }
  /** Those nobody has held since then leave the device. It is for one that is synced: what leaves can come again, and nothing made here waits. */
  async sweep(actor: string, since: number): Promise<number> {
    const old = await this.db.transaction((sql) =>
      sql('select 1 from mofu_partitions where actor = ? and at < ? limit 1', [actor, since]),
    )
    if (old.length === 0) return 0
    return this.quietly(async (sql) => {
      const [waiting] = await sql('select 1 from mofu_outbox where actor = ? limit 1', [actor])
      if (waiting) return 0
      // Looked at again here: one may have been held meanwhile.
      const parts = (await sql('select * from mofu_partitions where actor = ? and at < ?', [actor, since])) as Partition[]
      for (const p of parts) await this.leave(sql, this.tables.get(p.table)!, p.actor, p.partition)
      return parts.length
    })
  }
  /** Its rows leave the device, and nothing is said to the actor. What was written to them is still sent. */
  private async leave(sql: Run, t: Table, actor: string, partition: string) {
    await sql('delete from mofu_partitions where actor = ? and "table" = ? and "partition" = ?', [actor, t.def.name, partition])
    // Those the app sees, and those it has deleted and the actor has not.
    const own = t.def.partitionBy ? await sql(t.keysIn, [actor, partition]) : await sql(t.keys, [actor])
    const keys = [
      ...own,
      ...(await sql(`select distinct op -> '$.key' as k from mofu_outbox where actor = ? and "table" = ?`, [actor, t.def.name])),
    ].map((r) => r.k as string)
    await this.work(sql, actor, (of) =>
      of !== t
        ? undefined
        : {
            keys: [...new Set(keys)].map((k) => JSON.parse(k) as Key),
            change: (held) => {
              for (const [k, row] of held)
                if (row && (!t.def.partitionBy || t.partitionOf(row.values) === partition)) held.set(k, null)
            },
          },
    )
  }
  /** Whether its newest is here: all of it, where it is not held by the page. */
  async here(p: Part): Promise<boolean> {
    const ranges = await this.ranges(p)
    return due({ places: [], ranges }, this.tables.get(p.table)!.def.paged).length === 0
  }
  /** For the tests: now, whatever waits. */
  drop(p: Part): Promise<void> {
    return this.quietly((sql) => this.leave(sql, this.tables.get(p.table)!, p.actor, JSON.stringify(p.partition)))
  }
  /** What is held of a partition, the oldest first. */
  ranges(p: Part): Promise<Ranges> {
    return this.db.transaction(async (sql) => (await this.partition(sql, p))?.ranges ?? [])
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
    return this.db.transaction(
      async (sql) =>
        (
          await sql(
            'select 1 from mofu_asked where actor = ? and "table" = ? and "key" in (select value from json_each(?)) limit 1',
            [actor, table, JSON.stringify(keys)],
          )
        ).length === 0,
    )
  }

  /** What is not here of what is held by somebody, and was not asked for on this connection. */
  asks(session: Session, held: Part[]): Promise<Ask[]> {
    if (!session.caughtUp) return Promise.resolve([])
    const tables = [...this.tables.values()].filter((t) => t.asked && t.def.actor === kindOf(session.actor))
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
        const here = new Map((await this.partitions(sql, session.actor, t)).map((p) => [p.partition, p]))
        for (const { partition } of held.filter((h) => h.actor === session.actor && h.table === table)) {
          const p = here.get(JSON.stringify(partition)) ?? { partition: JSON.stringify(partition), places: [], ranges: [] }
          for (const next of due(p, t.def.paged))
            ask({ type: 'ask', request: session.requests++, table, partition: JSON.parse(p.partition) as Value, ...next })
        }
        const keys = (
          await sql('select "key" from mofu_asked where actor = ? and "table" = ? limit ?', [session.actor, table, KEYS])
        ).map((r) => JSON.parse(r.key as string) as Key)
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
      // Its rows were removed from the device, by this tab or another, since it connected.
      if (cursor === null) throw new OutOfStep('a page reached a device that has nothing of the actor')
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
      await sql('delete from mofu_asked where actor = ? and "table" = ? and "key" in (select value from json_each(?))', [
        actor,
        at.table,
        JSON.stringify(keys),
      ])
    }
    for (const [partition, ranges] of Map.groupBy(page.ranges, (r) => r.partition)) {
      const was = await this.partition(sql, { ...at, partition })
      const now = join([...(was?.ranges ?? []), ...ranges.map((r): Ranges[number] => [r.after, r.through ?? null])])
      const places = (was?.places ?? []).filter((x) => !reaches(now, x))
      await sql(
        'insert into mofu_partitions values (?, ?, ?, ?, ?, ?) on conflict do update set places = excluded.places, ranges = excluded.ranges',
        [actor, at.table, JSON.stringify(partition), this.now(), JSON.stringify(places), JSON.stringify(now)],
      )
    }
    const rows = Map.groupBy(
      page.rows.filter((r) => r.arrival <= cursor).map((r) => this.arrived(r)),
      (r) => r.table,
    )
    await this.work(sql, actor, (t) => {
      const of = rows.get(t.def.name)
      return of && { keys: of.map((r) => r.key), change: (held) => of.forEach((r) => held.set(mapKey(r.key), confirm(null, r, t))) }
    })
  }

  private async partitions(sql: Run, actor: string, t: Table) {
    return ((await sql('select * from mofu_partitions where actor = ? and "table" = ?', [actor, t.def.name])) as Partition[]).map(
      parsed,
    )
  }
  private async partition(sql: Run, p: Part) {
    const [found] = (await sql('select * from mofu_partitions where actor = ? and "table" = ? and "partition" = ?', [
      p.actor,
      p.table,
      JSON.stringify(p.partition),
    ])) as Partition[]
    return found && parsed(found)
  }

  // ---- what ends ----

  /** Continuity with the actor is lost: the outbox is emptied and handed back. What was in flight may have been applied; the rest was never sent. */
  private async reset(sql: Run, a: State, all = false, before: readonly TableDefinition[] = []): Promise<void> {
    const ops = (await sql('select seq, "table", op from mofu_outbox where actor = ? order by seq', [a.name])).map(operation)
    await this.write(sql, a.name, ops)
    await sql('delete from mofu_outbox where actor = ?', [a.name])
    await this.work(sql, a.name, (t) => ({ keys: ops.filter((o) => o.table === t.def.name).map((o) => o.key) }))
    await this.keep(
      sql,
      a.name,
      ops,
      (op) => ({ result: all || (a.sent !== null && op.seq <= a.sent) ? 'removed' : 'reset' }),
      before,
    )
    a.sent = null
    a.own = '[]'
    await sql(`update mofu_actors set sent = null, own = '[]' where name = ?`, [a.name])
  }
  /**
   * The outcomes of operations are kept for the app in the transaction that takes them out of the outbox, so that neither is without the other.
   * It is written as the app will be told it: by then its tables may be others. `before` has those of the build before.
   */
  private async keep(
    sql: Run,
    actor: string,
    ops: Operation[],
    of: (op: Operation) => { result: ChangeResult | 'removed' | 'reset'; reason?: string },
    before: readonly TableDefinition[] = [],
  ) {
    for (const op of ops) {
      const { result, reason } = of(op)
      if (result === 'applied') continue
      const names = (this.tables.get(op.table)?.def ?? before.find((t) => t.name === op.table))!.key
      const outcome: Omit<OperationOutcome, 'id'> = {
        actor,
        table: op.table,
        key: Object.fromEntries(names.map((c, i) => [c, op.key[i]!])),
        change: op.kind,
        values: written(op),
        outcome: result === 'rejected' ? { kind: result, ...(reason !== undefined && { reason }) } : { kind: result },
      }
      await sql('insert into mofu_outcomes values (?, ?)', [op.seq, JSON.stringify(outcome)])
    }
  }

  /** The database goes on as a new client. What was not confirmed may have been sent by the database it came from, so none is sent again. */
  startAsNewClient(client: string): Promise<void> {
    return this.quietly(async (sql) => {
      for (const a of (await sql('select * from mofu_actors')) as State[]) await this.reset(sql, a, true)
      await sql('update mofu_actors set cursor = null')
      await sql('update mofu_client set client = ?', [client])
    })
  }

  /** The rows of an actor leave the device. Where something has not been answered it says no and changes nothing, but with `discard`. */
  letGo(actor: string, discard: boolean): Promise<boolean> {
    return this.quietly(async (sql) => {
      const [a] = (await sql('select * from mofu_actors where name = ?', [actor])) as State[]
      if (!a) return true
      const [waiting] = await sql('select 1 from mofu_outbox where actor = ? limit 1', [actor])
      if (waiting && !discard) return false
      await this.reset(sql, a)
      for (const t of this.tables.values()) if (t.def.actor === kindOf(actor)) await sql(t.clear, [actor])
      await this.forget(sql, actor)
      return true
    })
  }
  private async forget(sql: Run, actor: string) {
    for (const kept of ['mofu_rows', 'mofu_partitions', 'mofu_asked', 'mofu_files'])
      await sql(`delete from ${kept} where actor = ?`, [actor])
    await sql('delete from mofu_actors where name = ?', [actor])
  }

  /** It cannot go on from where it is, and takes the actor whole when it next connects. */
  async giveUpCursor(actor: string) {
    await this.db.transaction((sql) => this.forgetCursor(sql, actor))
  }
  private forgetCursor(sql: Run, actor: string) {
    return sql('update mofu_actors set cursor = null where name = ?', [actor])
  }

  // ---- what is asked of it ----

  /** A table that actors of this kind sync. */
  table(kind: string, name: string): SyncedTable {
    const t = this.tables.get(name)
    if (t?.def.actor !== kind) throw new Error(`"${name}" is not a table that "${kind}" syncs`)
    return t.def
  }
  /** Whether what is held whole of an actor is here. */
  whole(actor: string): Promise<boolean> {
    return this.db.transaction(
      async (sql) => (await sql('select 1 from mofu_actors where name = ? and cursor is not null', [actor])).length > 0,
    )
  }

  /** The outcomes of operations that were not applied, which the app has not yet dealt with, in the order it made them. */
  outcomes(): Promise<OperationOutcome[]> {
    return this.db.transaction(async (sql) =>
      (await sql('select id, outcome from mofu_outcomes order by id')).map((r) => ({
        id: r.id as number,
        ...(JSON.parse(r.outcome as string) as Omit<OperationOutcome, 'id'>),
      })),
    )
  }
  /**
   * The app deals with it in `body`, and it is forgotten, in one transaction: what the app writes through `tx` is there
   * if and only if it is not told of this one again. Where `body` gives false nobody was told, and it is kept.
   */
  async deal(id: number, body: (tx: any) => Promise<boolean> = async () => true): Promise<void> {
    await this.db.transaction(async (sql, tx) => {
      // Another view may have resolved it after outcomes() took its snapshot.
      if (!(await sql('select 1 from mofu_outcomes where id=?', [id])).length) return
      if (await this.app('A listener of onFailedChange', body(tx))) await sql('delete from mofu_outcomes where id = ?', [id])
    })
  }

  /**
   * The app's part of a transaction. One that does not end holds the database, and says nothing: most often it waits for a
   * query it made otherwise than through `tx`, which waits for the transaction. So it is said, once, where it is long.
   */
  private async app<T>(what: string, body: Promise<T>): Promise<T> {
    const said = setTimeout(
      () =>
        console.warn(
          `mofu: ${what} has held the database for ${this.slow / 1000} s, and every other query waits for it. If it waits for a query made otherwise than through \`tx\`, it never ends: read and write through \`tx\` inside it.`,
        ),
      this.slow,
    )
    try {
      return await body
    } finally {
      clearTimeout(said)
    }
  }

  // ---- attachments ----

  /** An attachment made here, whose bytes are in the store. */
  async fileMade(actor: string, id: string, size: number, type: string): Promise<void> {
    await this.db.transaction((sql) =>
      sql(`insert into mofu_files (actor, id, size, type, made, state) values (?, ?, ?, ?, 1, 'unsent')`, [actor, id, size, type]),
    )
  }
  /** One brought here from the server. */
  async fileKept(actor: string, id: string, size: number, type: string): Promise<void> {
    await this.db.transaction((sql) =>
      sql(`insert or ignore into mofu_files (actor, id, size, type, made, state) values (?, ?, ?, ?, 0, 'stored')`, [
        actor,
        id,
        size,
        type,
      ]),
    )
  }
  /** Those made here that the server is not known to have: on their way, and refused. */
  filesToSend(actor: string): Promise<Sending[]> {
    return this.db.transaction(async (sql) =>
      (
        await sql(
          `select id, size, type, state, upload, marks from mofu_files where actor = ? and made = 1 and state <> 'stored' order by rowid`,
          [actor],
        )
      ).map((f) => ({ ...f, marks: JSON.parse(f.marks as string) }) as Sending),
    )
  }
  /** Read both queues at the same commit. An unanswered upload can outlive the row that referred to it. */
  queues() {
    return this.db.transaction(async (sql) => {
      const pending = await this.outbox(sql)
      const files = new Map(
        (await sql(
          `select actor, max(state = 'unsent') as unsent from mofu_files where made = 1 and state <> 'stored' group by actor`,
        )).map((f) => [f.actor as string, f.unsent === 1]),
      )
      return { pending, files }
    })
  }
  /** What the actor answered. Told of another upload than the one it has, the device has no marks: they are of that one. */
  async fileAttached(
    actor: string,
    id: string,
    answer: { stored: true } | { upload: string } | { refused: 'too large' | 'taken' },
  ): Promise<void> {
    await this.db.transaction(async (sql) => {
      if ('stored' in answer)
        await sql(`update mofu_files set state = 'stored', upload = null, marks = '[]' where actor = ? and id = ?`, [actor, id])
      else if ('refused' in answer)
        await sql('update mofu_files set state = ? where actor = ? and id = ? and made = 1', [
          answer.refused === 'taken' ? 'idTaken' : 'tooLarge',
          actor,
          id,
        ])
      else {
        await sql(`update mofu_files set marks = '[]' where actor = ? and id = ? and upload is not ?`, [actor, id, answer.upload])
        await sql(`update mofu_files set state = 'unsent', upload = ? where actor = ? and id = ? and made = 1`, [
          answer.upload,
          actor,
          id,
        ])
      }
    })
  }
  /** Storage took a part of an upload: its mark is kept, where that is still the upload. `part` counts from 0. */
  async fileMarked(actor: string, id: string, upload: string, part: number, mark: string): Promise<void> {
    await this.db.transaction((sql) =>
      sql(
        `update mofu_files set marks = json_set(marks, '$[' || cast(? as integer) || ']', ?) where actor = ? and id = ? and upload = ?`,
        [part, mark, actor, id, upload],
      ),
    )
  }
  /** The marks it has are not of the parts storage has: every part is sent again. */
  async fileUnmarked(actor: string, id: string): Promise<void> {
    await this.db.transaction((sql) => sql(`update mofu_files set marks = '[]' where actor = ? and id = ?`, [actor, id]))
  }
  /** The ids of an actor's attachments in the store. */
  filesOf(actor: string): Promise<string[]> {
    return this.db.transaction(async (sql) =>
      (await sql('select id from mofu_files where actor = ?', [actor])).map((f) => f.id as string),
    )
  }
  /** Those that may leave the store: the server has them, and nothing waiting to be sent references them. */
  filesRemovable(): Promise<Set<string>> {
    return this.db.transaction(
      async (sql) =>
        new Set(
          (
            await sql(
              `select id from mofu_files f where state = 'stored' and not exists (select 1 from mofu_outbox o where o.actor = f.actor and instr(o.op, f.id) > 0)`,
            )
          ).map((f) => f.id as string),
        ),
    )
  }
  /** It has left the store. */
  async fileRemoved(id: string): Promise<void> {
    await this.db.transaction((sql) => sql('delete from mofu_files where id = ?', [id]))
  }

  /** The actors with something not answered, and the last seq of each. */
  pending(): Promise<Pending> {
    return this.db.transaction((sql) => this.outbox(sql))
  }
  private async outbox(sql: Run): Promise<Pending> {
    return new Map(
      (await sql('select actor, min(seq) as first, max(seq) as last from mofu_outbox group by actor order by actor')).map(
        (r) => [r.actor as string, { first: r.first as number, last: r.last as number }],
      ),
    )
  }

  /** What is kept of an actor begins, where there is nothing. */
  private know(sql: Run, actor: string) {
    return sql(
      'insert into mofu_actors (name, last_batch) select ?, seq from mofu_client where not exists (select 1 from mofu_actors where name = ?)',
      [actor, actor],
    )
  }
  private async state(sql: Run, name: string): Promise<State> {
    const [a] = (await sql('select * from mofu_actors where name = ?', [name])) as State[]
    if (!a) throw new OutOfStep(`"${name}" was removed from this device`)
    return a
  }
  private quietly<T>(body: (sql: Run) => Promise<T>): Promise<T> {
    return this.db.transaction((sql) => hush(sql, () => body(sql)))
  }
}

const triggers = async (sql: Run) =>
  (await sql(
    `select name, sql from sqlite_master where type = 'trigger' and name like 'mofu\\_%' escape '\\' and name not glob 'mofu_observe_*'`,
  )) as {
    name: string
    sql: string
  }[]

/** The triggers do not record what is written meanwhile. It is within a transaction, so no other connection sees the flag, and none writes. */
async function hush<T>(sql: Run, body: () => Promise<T>): Promise<T> {
  await sql('update mofu_client set quiet = 1')
  const made = await body()
  await sql('update mofu_client set quiet = 0')
  return made
}

type Values = Record<string, Value>
const written = (op: Operation): Values | null =>
  op.kind === 'delete'
    ? null
    : op.kind === 'insert'
      ? op.values
      : {
          ...Object.fromEntries(Object.entries(op.values ?? {}).map(([c, w]) => [c, w.value])),
          ...Object.fromEntries(Object.entries(op.amounts ?? {}).map(([c, w]) => [c, w.amount])),
          ...Object.fromEntries(Object.entries(op.elements ?? {}).map(([c, w]) => [c, JSON.stringify(w.added)])),
          ...Object.fromEntries(Object.entries(op.entries ?? {}).map(([c, w]) => [c, JSON.stringify(w.set)])),
          ...Object.fromEntries(Object.entries(op.payloads ?? {}).map(([c, w]) => [c, w.payload])),
        }
/** What `mofu_rows` has in its last column. `was` is the confirmed row of one the outbox names, with its values. */
type Kept = Pick<Row, 'gens' | 'versions' | 'restarted'> & { was?: Row | null }

/** Which rows of a table are looked at, and what is changed in them as confirmed, by key. */
/** `more` puts into `mofu_work` the keys of rows that are too many to be given as `keys`. */
type Work = { keys: Key[]; more?: () => Promise<void>; change?: (held: Map<string, Row | null>) => void | Promise<void> }
/**
 * A row as it is looked at. `before` has it as it was kept: as confirmed, and as the app saw it, with its generations. Then it as
 * confirmed, the operations on it in the outbox, and what the app sees for that.
 */
type Looked = {
  key: Key
  before: { was: Row | null; shown: Values | null; gens: string[]; restarted: Row['restarted']; known?: true }
  was: Row | null
  mine: Operation[]
  row: Row | null
  lives: Lives
}

/** Whether an operation was made on the document a row has in this column. */
const ofOne = (op: Extract<Operation, { kind: 'update' }>, c: string, row: Pick<Row, 'gens' | 'restarted'> | null) =>
  !!row?.gens.includes(op.gen) && row.restarted[c] === op.payloads![c]!.on
const seen = (value: unknown): Value =>
  value instanceof Uint8Array || value instanceof ArrayBuffer ? toHex(value) : (value as Value)

/** What of a partition is to be asked for: the newest, and what is at the places wanted. Of one that is not held by the page, that is all before the head. */
function due(p: { places: Place[]; ranges: Ranges }, paged: boolean): (Place | { before?: undefined })[] {
  const head = headOf(p.ranges)
  const on = paged ? p.places : head && head[0] > 0 ? [{ before: head[0] }] : []
  return head ? on : [{}, ...on]
}

/** An operation as the outbox has it. SQLite's JSON says null where there is none. */
const operation = (r: Record<string, unknown>): Operation => {
  const op = JSON.parse(r.op as string)
  if (op.atomic === null) delete op.atomic
  if (op.kind === 'update')
    for (const w of [op.values, op.amounts, op.elements, op.entries, op.payloads].flatMap((of) => Object.values(of ?? {})) as any[])
      if (w && typeof w === 'object' && w.on === null) delete w.on
  if (op.after === null) delete op.after
  return { seq: r.seq, table: r.table, ...op } as Operation
}
