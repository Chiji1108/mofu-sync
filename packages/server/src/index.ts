// The server's core: what one sync actor does with its SQLite. It knows of no host, no socket and no clock but the
// one it is given. Its rules are the protocol's (website/content/docs/spec); the model in packages/model is run beside it.
//
// Built: tables held whole, by the partition and by the page, values with every resolution, counters, sets and maps, rows that exclude someone, catch-up, full resync,
// tombstones and their expiry, restore, documents, a check that corrects values, presence and broadcast.

import { Rejected, followingMax, relayed, relayMax, rowMax, type ColumnDefinition, type Manifest } from '@mofu-sync/definition'
import {
  elements,
  elementsOf,
  entries,
  entriesOf,
  entriesWritten,
  isScalar,
  merged,
  type Merged,
} from '@mofu-sync/definition/merge'
import type {
  Ask,
  Attach,
  Attached,
  Batch,
  Change,
  FromActor,
  ChangeResult,
  Changes,
  Hello,
  Incompatible,
  Key,
  Operation,
  Own,
  Page,
  Push,
  Range,
  Refused,
  Result,
  Said,
  Say,
  Stored,
  Value,
  Values,
  Welcome,
} from '@mofu-sync/definition/messages'
import { Copies, type Place } from './copies.ts'
import { Attachments, type AttachmentOptions } from './attachments.ts'
import { Downstream, content, type Rec, type Telling, type Told as ToldThrough } from './downstream.ts'
import { Table, TooLarge, TooMuch, both, fits, sees, visibilityOf, type Row, type Visibility } from './rows.ts'
import { first, type Sql } from './sql.ts'

export { Rejected } from '@mofu-sync/definition'
export type * from '@mofu-sync/definition/messages'
export type { Sql } from './sql.ts'
export type { Visibility } from './rows.ts'
export type { Rec, Telling } from './downstream.ts'
export { content } from './downstream.ts'
export { partBytes, type AttachmentOptions, type Status, type Storage } from './attachments.ts'

/** What a value column holds after a write: a function of what it held, what arrives, and whether the two are in conflict. */
export type Resolution = (write: { current: Value; incoming: Value; conflict: boolean }) => Value | Rejected

/**
 * What an identity may do, or null for nothing. `membership` names which time it was let in: where it is another than the
 * device last connected under, what the device has not sent is handed back to the app there, and not sent.
 */
export type Access = 'read' | 'write' | { access: 'read' | 'write'; membership?: string } | null

/** One change of a device's, as the app's check is given it. Null for a row that is not there. */
export type Write = {
  /** Optional application-verified installation, independent of backup-restorable sync metadata. */
  installation?: string
  table: string
  identity: string
  before: Values | null
  after: Values | null
  /** What the device sent of the columns that would change: what it set, or merged in, and how much it added to each counter. */
  changed: { values: Values; added: Record<string, number> }
}
/** What a check answers: nothing, to take it as it is; a refusal; or other values for columns the change carries, and whom a new row is for. */
export type Answer = void | Rejected | { values?: Values; exclude?: string[]; include?: string[] }
/** What a check of what is relayed answers: nothing, to let it through; a refusal; or who is not sent it. */
export type Relaying = (identity: string, what: unknown) => void | Rejected | { exclude?: string[] }

/** One row a transaction changed, for whoever is told of every change. `was` has what the columns written held before. */
export type Told = { table: string; version: number } & (
  { kind: 'insert'; row: Values } | { kind: 'update'; row: Values; was: Values } | { kind: 'delete'; row: Values }
)
/**
 * What one transaction changed, or a part of it: the version before it and the version after it. `late` where it is told again
 * after the transaction, when more may have changed since.
 */
export type Entry = { after: number; version: number; changes: Told[]; late?: true }

export type Options = {
  sql: Sql
  manifest: Manifest
  /**
   * How the writes of a value column are resolved, by table and column. One that is not named is written over. `latestEdit` is no
   * function of the two values: the one edited later stands, by the times the actor keeps for it.
   */
  resolutions?: Record<string, Record<string, Resolution | 'latestEdit'>>
  /** Scalar domain checks are independent of writer access or conflict resolution.
   * Reject invalid input before a resolver can mask it and check its result as well. */
  validators?: ReadonlyMap<string, ReadonlyMap<string, (value: Value) => Rejected | undefined>>
  /** The library for each format a payload column names. */
  formats?: Merged[]
  /** The app's checks of what is relayed. Anyone may say anything, where one is left out. */
  relay?: { presence?: Relaying; broadcast?: Relaying }
  /** The app's check on each change of a device's. */
  check?: (write: Write) => Answer
  /**
   * Whether an identity may connect, and may write: anyone may both, where it is not said. It is asked as a device connects, before
   * anything a device says is acted on, as the actor starts, of whoever stayed connected, and at `recheck`.
   */
  connect?: (identity: string) => Access
  /** Whether a device whose definition has this digest may connect. */
  takes?: (digest: string) => boolean
  /** Told what a transaction changed, inside it and at its end, in parts of about `partBytes`. What it throws undoes the transaction. */
  extension?: (entry: Entry) => void
  /** Told of what the app did wrong, and of what it threw where nothing is to stop for it. It is logged, where this is left out. */
  failed?: (error: unknown) => void
  /** 16 random bytes, as text. */
  newActorId: () => string
  /** The actor's clock, in milliseconds. */
  now: () => number
  /** The most rows read for one page, by table: 50 of a paged table and 1,000 of another, where it is not said. A page is also no larger than a message. */
  pageSize?: Record<string, number>
  /** How large a message is let grow, and a part of what an extension is told. */
  partBytes?: number
  /** The most that may follow one row, where it is another than `followingMax`: for a test. */
  followingMax?: number
  /** How long one that is sent much may take over a part before its connection is closed, in milliseconds. */
  partTimeout?: number
  /**
   * The tables whose rows are told to whatever follows them outside the actor, each whole or without some columns. Left out,
   * nothing is kept for it. `recordBytes` and `callBytes` are the most one record and one call may be: for a test.
   */
  downstream?: { actor: string; tables: Telling; recordBytes?: number; callBytes?: number }
  /** Attachments are taken: where their bytes are kept, and the largest one. Left out, every `attach` is refused as too large, and so no row references one. */
  attachments?: AttachmentOptions
  /** How much may be kept, in bytes of UTF-8, of rows written over while they are being sent. Past it whoever has come least far is closed, but for the last one: more than this is kept for one alone. */
  copiesMaxBytes?: number
}

/** Someone connected. `send` is given each message as JSON; `close` ends the connection. */
export interface Connection {
  /** Invalidation-only sockets fetch all rows and submit all writes over HTTP. */
  readonly notify?: () => void
  readonly installation?: string
  readonly client: string
  readonly identity: string
  /** Set as it is welcomed: who it was let in as, the digest of its definition, and the number that names it to the others. */
  as?: { identity: string; contract: string; number: number }
  /** What each speaker on it last said of itself, and who is not sent that. The host keeps it while the actor sleeps. */
  presences?: Record<string, { value: unknown; exclude: string[] }>
  /** Set while it is being sent more than a message holds. */
  place: Place | null
  /** What holds the socket writes it as the bytes a socket carries. One message may be given to many. */
  send(message: FromActor): void
  close(): void
}

const overwrite: Resolution = ({ incoming }) => incoming
const gone = { result: 'gone' } as const
const tooLarge = { result: 'rejected', reason: 'the row would be over 2,000,000 bytes' } as const
const tooMuch = { result: 'rejected', reason: 'more would follow a row than is sent with it' } as const
const applied = { result: 'applied' } as const
/** Thrown to undo writes that stand together, where one of them was not applied. */
const NOT = Symbol('not applied')
const rejected = (reason?: string) => ({ result: 'rejected' as const, reason })
type Last = Pick<Changes, 'caughtUp' | 'batch' | 'results'>
type Sent = { version: number; change: Change; visibility: Visibility }
type Judged = { result: ChangeResult; reason?: string }

/**
 * A write of the server's own that the actor did not make, and why: it would not make it another time either, as the rows are.
 * `kind` says whether that is for the rows: `'size'`, where the row is too large or its parent has no room for it, and `'gone'`,
 * where the row it is of or its parent is not there. Anything else is `'mistake'`: no rows would have it made.
 */
export class NotApplied extends Error {
  readonly result: string
  readonly reason?: string
  readonly kind: 'size' | 'gone' | 'mistake'
  constructor(message: string, result: string, reason?: string) {
    super(message)
    this.result = result
    this.reason = reason
    this.kind = result === 'gone' ? 'gone' : reason === tooLarge.reason || reason === tooMuch.reason ? 'size' : 'mistake'
  }
}

export class Core {
  /** The actor's id and its version, as they are in its database. */
  id = ''
  version = 0
  /** When the oldest delete still remembered was made, by the actor's clock: what the host sets its alarm by. */
  oldestDelete: number | undefined
  private expiredThrough = 0
  private options: Options
  private sql: Sql
  private tables: Map<string, Table>
  private connected = new Map<string, Connection>()
  private partBytes: number
  private followingMax: number
  private copies: Copies
  private downstream?: Downstream
  /** The attachments, where a table has a column for one. What is asked over HTTP is asked here. */
  readonly attachments?: Attachments
  /** In a transaction: what there is to tell an extension. */
  private open = false
  private telling: { after: number; bytes: number; changes: Told[]; sizes: number[] } = {
    after: 0,
    bytes: 0,
    changes: [],
    sizes: [],
  }
  private inExtension = false
  /** In a transaction: writes are being made that stand together or not at all. */
  private inWhole = false
  /** In a transaction: whose access is to be looked at once it has committed. */
  private rechecks = new Set<string>()
  /** In a transaction: what is to be said once it has committed. */
  private saying: unknown[] = []
  private formats: Map<string, Merged>

  constructor(options: Options) {
    this.options = options
    this.sql = options.sql
    this.partBytes = options.partBytes ?? 1_000_000
    this.followingMax = options.followingMax ?? followingMax
    this.copies = new Copies(this.sql)
    this.tables = new Map(options.manifest.tables.map((t) => [t.name, new Table(this.sql, t)]))
    this.formats = new Map((options.formats ?? []).map((f) => [f.format, f]))
    if (Attachments.among(this.tables.values())) {
      this.attachments = new Attachments(this.sql, this.tables, options.attachments, {
        now: options.now,
        access: (identity) => this.access(identity),
        stored: (id) => {
          const told: Stored = { type: 'stored', id }
          for (const c of this.connected.values()) if (this.attachments!.readable(c.identity, id)) c.send(told)
        },
        failed: (e) => this.failed(e),
      })
    }
    if (options.downstream)
      this.downstream = new Downstream(
        this.sql,
        this.tables,
        options.downstream.tables,
        options.downstream.actor,
        options.downstream,
      )
    for (const t of options.manifest.tables) {
      const missing = t.columns.find((c) => c.representation === 'payload' && !this.formats.has(c.format!))
      if (missing) throw new Error(`"${t.name}" has a column in the format "${missing.format}", which this server was not given`)
      const not = t.columns.some(
        (c) =>
          (c.representation === 'payload' && c.type !== 'blob') ||
          (c.type === 'blob' &&
            (t.key.includes(c.name) ||
              c.name === t.partitionBy ||
              t.parent?.by.includes(c.name) ||
              c.representation === 'counter')) ||
          ((c.representation === 'set' || c.representation === 'map') && (c.type !== 'text' || c.nullable)),
      )
      if (not) throw new Error(`"${t.name}" is synced in a way this server does not have yet`)
      if (!t.parent) continue
      const child = this.table(t.name)
      child.parent = this.table(t.parent.table)
      child.parent.followed.push(child)
    }
  }

  /**
   * The actor starts. `another` says that what is stored was set back in time, which nothing in it can tell: it is then another
   * actor from here on, which every device takes whole, and whoever was connected before is to be closed by the host.
   */
  start(another = false) {
    return this.sql.transaction(() => {
      this.sql.run(
        `create table if not exists mofu_actor (one integer primary key check (one = 1), id text not null, expired_through integer not null)`,
      )
      // Kept in the order of the deletes, which is the order catch-up reads them in and the order they expire in.
      this.sql.run(
        `create table if not exists mofu_tombstones (version integer primary key, tab text not null, key text not null, gens text not null, arrival integer not null, visibility text, at integer not null)`,
      )
      this.sql.run(`create index if not exists mofu_tombstones_key on mofu_tombstones (tab, key)`)
      this.sql.run(
        `create table if not exists mofu_clients (client text primary key, batch integer not null, after integer not null, version integer not null, results text, at integer not null) without rowid`,
      )
      for (const t of this.tables.values()) t.setUp()
      this.copies.setUp()
      const was = first(this.sql.run('select * from mofu_actor'))
      const fresh = !was || another
      this.id = fresh ? this.options.newActorId() : (was.id as string)
      this.expiredThrough = (was?.expired_through as number | undefined) ?? 0
      if (fresh) this.sql.run('insert or replace into mofu_actor values (1, ?, ?)', this.id, this.expiredThrough)
      // The version is not stored: whatever took the last one, a row or a delete, has it. So a change writes no counter.
      const deleted = first(this.sql.run('select max(version) as v from mofu_tombstones'))!.v as number | null
      this.version = Math.max(this.expiredThrough, deleted ?? 0, ...[...this.tables.values()].map((t) => t.greatest()))
      this.oldestDelete = this.findOldest()
      this.attachments?.setUp()
      this.downstream?.setUp(this.version, another)
    })
  }

  // ---- downstream ----

  /** Whether there is something to tell downstream. */
  get untold(): boolean {
    return !!this.downstream?.due(this.version, this.expiredThrough)
  }
  /**
   * What is told downstream next: as much as one call takes, or `most` records. Once it is known to be stored, what it says was
   * `told` is given to `tellStored`; until then the same is asked for again, as the rows are by then. None, without `downstream`.
   */
  tellNext(most?: number): { records: Rec[]; contents: Uint8Array[]; told: ToldThrough } | undefined {
    return this.downstream && this.sql.transaction(() => this.downstream!.next(this.version, this.expiredThrough, most))
  }
  tellStored(told: ToldThrough): void {
    this.downstream?.stored(told)
  }
  /** Every row is told again, from the first: for a projection made new, or one that was away for longer than the stream keeps records. */
  republish(): void {
    this.downstream?.again(this.version)
  }
  /** The last that is told of an actor that ends: a pass with nothing in it. No word of the rows before counts after it, in whatever order it is read. */
  get ending(): Rec | undefined {
    return (
      this.downstream && {
        format: 1,
        actor: this.options.downstream!.actor,
        pass: this.downstream.told.pass + 1,
        version: this.version,
        kind: 'all',
      }
    )
  }

  // ---- devices ----

  /** Connecting, then catching up: all of it one reading of the actor. */
  hello(to: Connection, hello: Hello): void {
    // The database is another's than who is asking: neither is sent what is the other's.
    if (this.ended) return this.refuse(to, 'ended')
    if (hello.account !== to.identity) return this.refuse(to, 'unauthenticated')
    const may = this.access(to.identity)
    if (!may) return this.refuse(to, 'refused')
    // An authenticated replacement retires the old writer even when its
    // build now needs an upgrade. A refused attempt can't evict a peer.
    const earlier = this.connected.get(hello.client)
    if (earlier && earlier !== to) this.end(earlier)
    if (!(this.options.takes?.(hello.contract) ?? true)) {
      to.send({ type: 'incompatible' })
      return to.close()
    }
    // What the device holds was sent to someone else, is of another actor, or may have a row it would not be told is gone.
    const fullResync =
      hello.cursor === null ||
      hello.actor !== this.id ||
      hello.cursor < this.expiredThrough ||
      hello.syncedIdentity !== may.identity
    to.as = {
      identity: may.identity,
      contract: hello.contract,
      number: Math.max(0, ...[...this.connected.values()].map((c) => c.as!.number)) + 1,
    }
    this.connected.set(to.client, to)
    to.send({
      type: 'welcome',
      actor: this.id,
      identity: may.identity,
      version: this.version,
      lastBatch: this.client(hello.client).number,
      fullResync,
    })
    if (to.notify) return
    // Who is here already, as each last said.
    for (const other of this.others(to)) {
      for (const [speaker, p] of Object.entries(other.presences ?? {}))
        if (!p.exclude.includes(to.identity)) this.present(to, other, speaker, p.value)
    }
    this.read([to], fullResync ? null : hello.cursor)
  }

  private access(identity: string) {
    const may = this.options.connect ? call(this.options.connect, identity) : 'write'
    if (!may) return undefined
    const { access, membership } = typeof may === 'string' ? { access: may, membership: undefined } : may
    return { writes: access === 'write', identity: membership === undefined ? identity : JSON.stringify([identity, membership]) }
  }
  /** What one that was welcomed may do now. One that may not stay is closed, and it is as if it were not there. */
  private still(c: Connection) {
    // Another of the client's has taken its place.
    if (this.connected.get(c.client) !== c) return undefined
    try {
      const may = this.access(c.identity)
      if (!may) return void this.refuse(c, 'refused')
      if (may.identity === c.as?.identity) return may
    } catch (e) {
      // Not known to be let in, it is not kept. It is asked again as it connects again.
      this.failed(e)
    }
    return void this.end(c)
  }
  private refuse(c: Connection, reason: Refused['reason']) {
    c.send({ type: 'refused', reason })
    this.end(c)
  }
  /**
   * What an identity may do has changed: its connections are looked at again. In a transaction it is done once that has committed,
   * before anything more is sent, and not at all where it has not.
   */
  recheck(identity: string): void {
    if (this.open) return void this.rechecks.add(identity)
    for (const c of [...this.connected.values()]) if (c.identity === identity) this.still(c)
  }

  /** The device has the last part it was sent, and takes the next. */
  next(to: Connection): void {
    if (this.still(to) && to.place) this.send([to], to.place)
  }
  /** What has changed since a version, or all there is, as it is now. */
  private read(to: Connection[], since: number | null, last?: Last) {
    this.send(to, { since, through: since ?? 0, end: this.version, asked: 0 }, last)
  }
  private end(connection: Connection) {
    this.closed(connection)
    connection.close()
  }

  /**
   * The connections the host kept while the actor slept, all of them, or none: each was welcomed, and has missed nothing. The app
   * may have been deployed anew meanwhile, so one it would not welcome now is closed.
   * It is called once, after `start`. What was copied for one that is no longer among them is let go. `gone` are those that closed
   * while it slept.
   */
  resume(connections: Connection[], gone: Connection[] = []) {
    for (const c of gone) this.connected.set(c.client, c)
    for (const c of connections) {
      this.connected.set(c.client, c)
      if (c.place) this.copies.readers.add(c)
      if (this.still(c) && !(this.options.takes?.(c.as!.contract) ?? true)) this.end(c)
    }
    for (const c of gone) this.closed(c)
    this.copies.release()
  }
  closed(connection: Connection) {
    if (this.connected.get(connection.client) === connection) {
      this.connected.delete(connection.client)
      for (const [speaker, p] of Object.entries(connection.presences ?? {}))
        for (const other of this.others(connection))
          if (!p.exclude.includes(other.identity)) this.present(other, connection, speaker, null)
      // What the host keeps with it may be read again.
      if (connection.presences) connection.presences = undefined
    }
    if (this.copies.readers.delete(connection)) this.copies.release()
  }
  get connections(): number {
    return this.connected.size
  }
  get inTransaction(): boolean {
    return this.open
  }

  // ---- what is relayed and not stored ----

  /** What a device says is sent on to the others. Where it may not say it, nothing is done and it is not told. */
  say(from: Connection, m: Say): void {
    if (!this.still(from)) return
    const { relay } = this.options
    const ask = (check: Relaying | undefined, what: unknown) => (check && call(check, from.identity, what)) ?? {}
    if ('event' in m) {
      if (relayed(m.event) > relayMax) return this.failed(`mofu: an event of ${from.identity} was passed over: it is too large`)
      const answer = ask(relay?.broadcast, m.event)
      if (answer instanceof Rejected) return
      for (const other of this.others(from))
        if (!answer.exclude?.includes(other.identity)) other.send({ type: 'said', identity: from.identity, event: m.event })
      return
    }
    // Nobody is asked whether a presence may be taken away.
    const answer = m.presence === null ? {} : ask(relay?.presence, m.presence)
    if (answer instanceof Rejected) return
    const { exclude = [] } = answer
    const { [m.speaker]: was, ...presences } = from.presences ?? {}
    if (m.presence !== null) presences[m.speaker] = { value: m.presence, exclude }
    if (Object.values(presences).reduce((n, p) => n + relayed(p.value), 0) > relayMax)
      return this.failed(`mofu: a presence of ${from.identity} was passed over: there is no room for it`)
    from.presences = presences
    for (const other of this.others(from)) {
      const sees = m.presence !== null && !exclude.includes(other.identity)
      // One who was sent the last and is not sent this one is told it is gone.
      if (sees || (was && !was.exclude.includes(other.identity)))
        this.present(other, from, String(m.speaker), sees ? m.presence : null)
    }
  }
  /** The app's server says something once, to whoever is connected. In a transaction it is said once that has committed. */
  broadcast(event: unknown): void {
    if (this.open) return void this.saying.push(event)
    for (const c of this.connected.values()) if (!c.notify) c.send({ type: 'said', identity: null, event })
  }
  private others(than: Connection): Connection[] {
    return [...this.connected.values()].filter((c) => c !== than && !c.notify)
  }
  private present(to: Connection, who: Connection, speaker: string, presence: unknown) {
    to.send({ type: 'said', connection: who.as!.number, identity: who.identity, speaker: Number(speaker), presence })
  }

  /** The actor is no more: whoever is connected, or connects from here on, is told so. The host sees to what is stored. */
  destroy(): void {
    this.ended = true
    for (const c of [...this.connected.values()]) this.refuse(c, 'ended')
  }
  private ended = false

  /** A device asks to send an attachment it made. Storage is asked first where the actor does not have it, so the answer comes after a time. */
  async attach(from: Connection, m: Attach): Promise<void> {
    const may = this.still(from)
    if (!may) return
    try {
      const answer = this.attachments
        ? await this.attachments.attach(from.identity, may.writes, m.id, m.size, m.mediaType)
        : { refused: 'too large' as const }
      if (answer && this.connected.get(from.client) === from) from.send({ type: 'attached', id: m.id, ...answer })
    } catch (e) {
      // Storage did not answer. The device asks again as it connects again, so it is made to.
      this.failed(e)
      if (this.connected.get(from.client) === from) this.end(from)
    }
  }

  /** A batch: applied once, each operation by the one rule, and answered. */
  push(from: Connection, push: Push): void {
    // Read from a socket that is no longer the client's, or of one who may not connect any more, it is not applied.
    const may = this.still(from)
    if (!may) return
    if (push.batch <= this.client(from.client).number) return
    const after = this.version
    const batch: Batch = { number: push.batch, after, version: after }
    const results: Result[] = []
    this.transaction(
      () => {
        const judge = (op: Operation) => {
          const { result, reason } = may.writes
            ? this.apply(op, after, from.identity, {}, push.own, from.installation)
            : rejected('only reading is allowed here')
          results.push(reason === undefined ? [op.seq, result] : [op.seq, result, reason])
          return result
        }
        // One that could not be read was of a transaction too: none of that is applied.
        const unread = new Set((push.unread ?? []).map((u) => u.atomic))
        for (let i = 0; i < push.ops.length;) {
          const { atomic } = push.ops[i]!
          if (atomic === undefined) {
            judge(push.ops[i++]!)
            continue
          }
          // The operations of one transaction of the app's: all are applied, or none is.
          const all = push.ops.slice(i, push.ops.findLastIndex((op) => op.atomic === atomic) + 1)
          i += all.length
          const told = results.length
          const not = unread.has(atomic) || this.whole(() => all.every((op) => judge(op) === 'applied'))
          if (!not) continue
          // The one that was not applied says why, and the others that it was not.
          const [failed] = results.splice(told).filter(([, result]) => result !== 'applied')
          for (const op of all)
            results.push(op.seq === failed?.[0] ? failed : [op.seq, 'rejected', 'another write of its transaction was not applied'])
        }
        for (const { seq, unread } of push.unread ?? []) results.push([seq, 'rejected', unread])
        // What an extension writes after it is no part of the batch: the device has not seen that.
        batch.version = this.version
        this.sql.run(
          'insert or replace into mofu_clients values (?, ?, ?, ?, ?, ?)',
          from.client,
          batch.number,
          after,
          batch.version,
          JSON.stringify(results),
          this.options.now(),
        )
      },
      { from, batch, results },
    )
  }

  private client(client: string): Batch & { results?: Result[] } {
    const c = first(this.sql.run('select * from mofu_clients where client = ?', client))
    if (!c) return { number: 0, after: 0, version: 0, results: [] }
    return {
      number: c.batch as number,
      after: c.after as number,
      version: c.version as number,
      results: c.results === null ? undefined : (JSON.parse(c.results as string) as Result[]),
    }
  }

  /**
   * Rows a device does not hold, as they are now. It has been sent every change up to now, but where it is being sent parts: then
   * it keeps the page aside until what it is sent has come as far.
   */
  ask(from: Connection, ask: Ask): void {
    if (!this.still(from)) return
    const t = this.table(ask.table)
    if (t.whole || t.parent)
      throw new Error(`"${t.name}" is ${t.parent ? 'sent with the rows it follows' : 'held whole'}, and is not asked for`)
    const page: Omit<Page, 'rows'> = { type: 'page', request: ask.request, ranges: [], version: this.version }
    const rows: Page['rows'] = []
    let bytes = 0
    /** Puts a row in the page with all that follow it, where the device may see it and there is room. The first always has room. */
    const put = (row: Row): boolean => {
      const more: Page['rows'] = []
      let size = bytes
      for (const [of, r] of this.family(t, row, from.identity)) {
        const change = inserted(of, r)
        size += sizeOf(change)
        if (rows.length > 0 && size > this.partBytes) return false
        more.push(change)
      }
      rows.push(...more)
      bytes = size
      return true
    }
    if ('keys' in ask) {
      page.gone = []
      for (const key of ask.keys) {
        const row = t.isKey(key) ? t.get(key) : undefined
        if (!row || !sees(row.visibility, from.identity)) page.gone.push(key)
        else if (put(row)) page.ranges.push({ partition: t.partitionOf(row.values), after: row.arrival - 1, through: row.arrival })
        else break
      }
    } else {
      const newer = ask.after !== undefined
      // A page that reaches the present is the head, and has no end.
      const through = ask.before !== undefined && ask.before < this.version ? ask.before : undefined
      const range: Range = { partition: ask.partition, after: newer ? Math.min(ask.after, this.version) : 0, through }
      // What is read is bounded, and not what is sent: of rows that are for others a page may have none.
      let left = this.options.pageSize?.[t.name] ?? (t.paged ? 50 : 1000)
      for (const row of newer ? t.arrivedAfter(ask.partition, range.after) : t.arrived(ask.partition, through ?? this.version)) {
        if (left-- > 0 && put(row)) continue
        if (newer) range.through = row.arrival - 1
        else range.after = row.arrival
        break
      }
      page.ranges.push(range)
    }
    from.send({ ...page, rows })
  }

  /** A row and those that follow it, each after the one it follows: of them what an identity is sent. */
  private *family(t: Table, row: Row, identity: string): Iterable<[Table, Row]> {
    if (!sees(row.visibility, identity)) return
    yield [t, row]
    for (const child of t.followed) for (const r of child.following(row.key)) yield* this.family(child, r, identity)
  }
  /** The rows that follow one go as it does, at the version of its delete, which is all that is remembered of them. */
  private deleteFollowing(t: Table, key: Key, ver: number) {
    for (const child of t.followed) {
      // Each is read only where there is something to do with it.
      if (child.followed.length > 0 || this.copies.readers.size > 0 || this.attachments?.within(child)) {
        for (const row of child.following(key)) {
          this.attachments?.wrote(child.name, row.key, undefined)
          this.copies.keep(child, row, ver)
          this.deleteFollowing(child, row.key, ver)
        }
      }
      child.deleteFollowing(key)
    }
  }

  // ---- the app's own writes ----

  /** A row the server makes. No check is asked, so whom it is for is said here. */
  insert(table: string, values: Values, gen: string, visibility: { exclude?: string[]; include?: string[] } = {}) {
    this.write(
      { kind: 'insert', table, key: this.table(table).key.map((c) => values[c] ?? null), gen, values, seen: this.version },
      visibility,
    )
  }
  /** Sets value columns, merges into documents, and adds to counters. Nothing is in conflict with it and no resolution is asked. */
  update(table: string, key: Key, values: Values, amounts: Record<string, number> = {}) {
    const row = this.held(table, key)
    const on = (c: string) => row.restarted[c]
    const all = Object.entries(values)
    const of = ([c]: [string, Value]) => this.table(table).columns.get(c)?.representation
    const document = (x: [string, Value]) => of(x) === 'payload'
    // A counter has no value to set that a device's adding would not be lost under: it is added to, or begun again.
    for (const x of all)
      if (of(x) === 'counter') throw new Error(`"${x[0]}" is a counter: an update adds to it, and it is set by beginning it again`)
    /** A set is written whole: what it has that the row has not is put in, and what the row has that it has not is taken out. */
    const written = (c: string, value: Value) => {
      const [now, was] = [elementsOf(value), elementsOf(row.values[c]) ?? []]
      if (!now) throw new Error(`"${c}" is a set: a JSON array of texts and numbers, with none twice`)
      return { added: now.filter((x) => !was.includes(x)), removed: was.filter((x) => !now.includes(x)), on: on(c) }
    }
    /** A map is written whole too: the keys that hold another value than the row's are set, and those it has not are removed. */
    const mapped = (c: string, value: Value) => {
      const now = entriesOf(value)
      if (!now) throw new Error(`"${c}" is a map: a JSON object whose keys hold texts, numbers, true, false or null`)
      return { ...entriesWritten(entriesOf(row.values[c]) ?? new Map(), now), on: on(c) }
    }
    this.write({
      kind: 'update',
      table,
      key,
      gen: row.gens[0]!,
      values: Object.fromEntries(
        all
          .filter((x) => !document(x) && of(x) !== 'set' && of(x) !== 'map')
          .map(([c, value]) => [c, { value, base: this.version, on: on(c) }]),
      ),
      elements: Object.fromEntries(all.filter((x) => of(x) === 'set').map(([c, value]) => [c, written(c, value)])),
      entries: Object.fromEntries(all.filter((x) => of(x) === 'map').map(([c, value]) => [c, mapped(c, value)])),
      payloads: Object.fromEntries(
        all.filter((x) => document(x) && x[1] !== null).map(([c, value]) => [c, { payload: value as string, on: on(c) }]),
      ),
      amounts: Object.fromEntries(Object.entries(amounts).map(([c, amount]) => [c, { amount, on: on(c) }])),
    })
  }
  delete(table: string, key: Key) {
    this.write({ kind: 'delete', table, key, gen: this.held(table, key).gens[0]! })
  }
  /** Each column holds the value given and begins a generation, which no write made before reaches. */
  restartColumns(table: string, key: Key, values: Values) {
    this.transaction(() => {
      const before = this.held(table, key)
      const row: Row = { ...before, values: { ...before.values }, wrote: { ...before.wrote }, restarted: { ...before.restarted } }
      const t = this.table(table)
      for (const c of Object.keys(values))
        if (t.places(c) || !t.columns.has(c) || !fits(t.columns.get(c)!, values[c]!))
          throw new Error(`"${c}" cannot be restarted at that value`)
      const ver = this.version + 1
      for (const [c, value] of Object.entries(values)) {
        const invalid = this.options.validators?.get(table)?.get(c)?.(value)
        if (invalid) throw new Error(invalid.reason)
        const held = this.merge(t, c, null, value)
        if (held instanceof Rejected) throw new Error(`"${c}" cannot be restarted at that value`)
        row.values[c] = held
        row.wrote[c] = row.restarted[c] = ver
      }
      const { result, reason } = this.save(t, row, Object.keys(values), before, null)
      if (result !== 'applied') throw new Error(`${table} ${JSON.stringify(key)} was not restarted${reason ? `: ${reason}` : ''}`)
    })
  }
  private held(table: string, key: Key): Row {
    const row = this.table(table).get(key)
    if (!row) throw new Error(`${table} has no row ${JSON.stringify(key)}`)
    return row
  }
  private write(
    op:
      | Omit<Extract<Operation, { kind: 'insert' }>, 'seq'>
      | Omit<Extract<Operation, { kind: 'update' }>, 'seq'>
      | Omit<Extract<Operation, { kind: 'delete' }>, 'seq'>,
    visibility?: { exclude?: string[]; include?: string[] },
  ) {
    this.transaction(() => {
      const { result, reason } = this.apply({ ...op, seq: 0 } as Operation, this.version, null, visibility)
      if (result !== 'applied')
        throw new NotApplied(
          `${op.kind} of ${op.table} ${JSON.stringify(op.key)} was ${result}${reason ? `: ${reason}` : ''}`,
          result,
          reason,
        )
    })
  }

  /**
   * Several writes as one transaction: where `body` throws, none is kept. One inside another joins it, and is kept or not as that is. The extension is
   * told at its end, and the devices once it has committed.
   */
  transaction(body: () => void | undefined, push?: { from: Connection; batch: Batch; results: Result[] }): void {
    if (this.ended) throw new Error('this sync actor was ended')
    if (this.open) return call(body)
    const after = this.version
    const { bytes } = this.copies
    this.open = true
    this.telling = { after, bytes: 0, changes: [], sizes: [] }
    try {
      this.sql.transaction(() => {
        call(body)
        // What the extension writes to synced tables joins the transaction, and is told next.
        while (this.telling.changes.length > 0) this.tell()
      })
    } catch (e) {
      this.version = after
      this.copies.bytes = bytes
      this.rechecks.clear()
      this.saying = []
      throw e
    } finally {
      this.open = false
    }
    for (const identity of this.rechecks) this.recheck(identity)
    this.rechecks.clear()
    const { from, batch, results } = push ?? {}
    // One still being sent something large comes to these too, in its own time.
    if (this.version > after) {
      const readers: Connection[] = []
      for (const c of this.connected.values()) {
        if (c === from || c.place) continue
        if (c.notify) c.notify()
        else readers.push(c)
      }
      this.read(readers, after, {})
    }
    // A batch that changed nothing is still answered.
    if (from && !from.place && this.connected.get(from.client) === from) this.read([from], after, { batch, results })
    for (const event of this.saying.splice(0)) this.broadcast(event)
    // Over the room there is for copies, those furthest from their end are closed and begin again. The last one is not: closed, it
    // would be sent the same again and closed again, for ever. What is kept for it alone is no more than the rows it is being sent.
    while (this.copies.bytes > (this.options.copiesMaxBytes ?? 1_000_000_000) && this.copies.readers.size > 1) {
      this.end([...this.copies.readers].reduce((x, y) => (y.place!.through < x.place!.through ? y : x)))
    }
  }

  // ---- the one rule ----

  /**
   * How one change is applied. `start` is the version before its batch, and `identity` null for a write of the app's on
   * the server. `own` is the push's.
   */
  private apply(
    op: Operation,
    start: number,
    identity: string | null,
    said: { exclude?: string[]; include?: string[] } = {},
    own: Own = [],
    installation?: string,
  ): Judged {
    const t = this.tables.get(op.table)
    if (!t?.isKey(op.key)) return rejected('no such table or key')
    const row = t.get(op.key)
    // A row the sender is not sent is, for the sender, a row that is not there.
    const hidden = row && identity !== null && !sees(row.visibility, identity)
    const ver = this.version + 1
    /** The app's check, and what it corrects put into `after`. It may set columns the change carries, and no other. */
    const check = (after: Values | null, changed: Write['changed'] = { values: {}, added: {} }): Exclude<Answer, void> => {
      if (identity === null || !this.options.check) return said
      const answer =
        call(this.options.check, {
          table: t.name,
          identity,
          ...(installation && { installation }),
          before: row?.values ?? null,
          after: after && { ...after },
          changed,
        }) ?? {}
      if (answer instanceof Rejected || !answer.values) return answer
      for (const [c, v] of Object.entries(answer.values)) {
        const column = t.columns.get(c)
        // Into a row that is there, only a value is written as it is.
        if (!after || !column || !(c in changed.values) || t.places(c) || (row && column.representation !== 'value')) {
          if (v !== after?.[c])
            this.failed(`mofu: the check of "${t.name}" set "${c}", which the change does not carry: it was passed over`)
        } else if (fits(column, v)) {
          const invalid = this.options.validators?.get(t.name)?.get(c)?.(v)
          if (invalid) return invalid
          after[c] = v
        } else return this.fault(`the check of "${t.name}" gave "${c}" a value it cannot hold`)
      }
      return answer
    }

    if (op.kind !== 'delete' && op.at !== undefined && !Number.isSafeInteger(op.at)) return rejected('not a time')
    if (op.kind === 'insert') {
      const given = Object.entries(op.values)
      if (
        !given.every(([c, v]) => t.columns.has(c) && fits(t.columns.get(c)!, v)) ||
        t.key.some((c, i) => c in op.values && op.values[c] !== op.key[i])
      )
        return rejected('not values of this table')
      const values: Values = { ...op.values, ...Object.fromEntries(t.key.map((c, i) => [c, op.key[i]!])) }
      if (hidden) return gone
      const validate = this.options.validators?.get(t.name)
      if (validate) {
        for (const [c, v] of Object.entries(values)) {
          const invalid = validate.get(c)?.(v)
          if (invalid) return rejected(invalid.reason)
        }
      }
      const parent = t.parent && t.parentOf(values)
      if (t.parent && (!parent || (identity !== null && !(sees(parent.visibility, identity) && parent.gens.includes(op.parent!)))))
        return gone
      /** Whom the row is for: those the check says, and of them who is sent the one it follows. */
      const of = (answer: Exclude<Answer, void | Rejected>) => both(visibilityOf(answer), parent?.visibility ?? null)
      if (row) {
        if (given.some(([c, v]) => t.places(c) && v !== row.values[c])) return rejected('the row is there, in another place')
        // Two devices made one row: this insert is coalesced into it. It was made knowing of no row, so of no generation
        // of a column: it does not reach one the server has restarted.
        const next: Row = {
          ...row,
          values: { ...row.values },
          gens: [...row.gens],
          joined: [...row.joined],
          wrote: { ...row.wrote },
          edited: { ...row.edited },
        }
        const changed: Write['changed'] = { values: {}, added: {} }
        for (const [c, v] of given) {
          if (t.places(c) || row.restarted[c] !== undefined) continue
          const { representation } = t.columns.get(c)!
          const value =
            representation === 'counter'
              ? sum(row.values[c]!, v)
              : representation === 'payload'
                ? this.merge(t, c, row.values[c]!, v)
                : representation === 'set'
                  ? elements(row.values[c] as string, elementsOf(v)!, [])
                  : representation === 'map'
                    ? entries(row.values[c] as string, Object.fromEntries(entriesOf(v)!), [])
                    : this.resolve(t, c, row, next, v, 0, start, [], identity, op.at)
          if (value === undefined) return rejected('a counter cannot hold the sum')
          if (value instanceof Rejected) {
            if (representation === 'payload') return rejected(value.reason)
            continue
          }
          if (value === row.values[c] && next.edited[c] === row.edited[c]) continue
          next.values[c] = value
          if (representation === 'counter') changed.added[c] = v as number
          else changed.values[c] = v
        }
        const answer = check(next.values, changed)
        if (answer instanceof Rejected) return rejected(answer.reason)
        const written = this.wrote(next, row, ver)
        // Two inserts are one row only where they are sent to the same identities.
        if (JSON.stringify(of(answer)) !== JSON.stringify(row.visibility)) return rejected('the row is there, for others')
        if (!row.gens.includes(op.gen)) {
          next.gens.push(op.gen)
          next.joined.push(ver)
        } else if (written.length === 0) return applied
        return this.save(t, next, written, row, identity)
      }
      const deleted = first(
        this.sql.run(
          'select gens, version from mofu_tombstones where tab = ? and key = ? order by version desc limit 1',
          t.name,
          JSON.stringify(op.key),
        ),
      )
      // Made without knowing of the delete.
      if (
        deleted &&
        identity !== null &&
        !(op.after !== undefined && (JSON.parse(deleted.gens as string) as string[]).includes(op.after)) &&
        op.seen < (deleted.version as number)
      )
        return gone
      for (const [c, v] of given) {
        if (t.columns.get(c)!.representation !== 'payload') continue
        const held = this.merge(t, c, null, v)
        if (held instanceof Rejected) return rejected(held.reason)
        values[c] = held
      }
      const answer = check(values, { values: { ...values }, added: {} })
      if (answer instanceof Rejected) return rejected(answer.reason)
      const visibility = of(answer)
      const no = this.attachments?.refused(t.name, values, Object.keys(values), identity)
      if (no) return rejected(no)
      // A writer is always sent its own row: a check that says otherwise is refused, not mended.
      if (identity !== null && !sees(visibility, identity))
        return rejected(this.fault(`the check of "${t.name}" leaves the writer out`).reason)
      // Under the latest edit a value is held with its time, from the first.
      const edited = Object.fromEntries(
        Object.keys(values)
          .filter((c) => this.options.resolutions?.[t.name]?.[c] === 'latestEdit')
          .map((c) => [c, this.editedAt(identity, op.at)]),
      )
      const made: Row = {
        key: op.key,
        values,
        arrival: ver,
        version: ver,
        visibility,
        gens: [op.gen],
        joined: [],
        wrote: {},
        restarted: {},
        edited,
        following: 0,
      }
      if (t.parent) made.bytes = sentAs(t, made)
      const insert = () => {
        t.insert(made)
        if (!t.parent) return
        // With the table's defaults, which are known only now.
        const bytes = sentAs(t, made)
        if (bytes !== made.bytes) t.count(made.key, (made.bytes = bytes))
        this.follow(t, made.values, bytes)
      }
      const failed = this.attempt(() => (t.parent ? this.sql.transaction(insert) : insert()))
      if (failed) return failed
      this.attachments?.wrote(t.name, made.key, made.values)
      return this.took({ table: t.name, version: ver, kind: 'insert', row: values })
    }

    // An update or a delete touches the generation it names and no other.
    if (!row || hidden || !row.gens.includes(op.gen)) return gone
    if (op.kind === 'delete') {
      const answer = check(null)
      if (answer instanceof Rejected) return rejected(answer.reason)
      const { bytes } = this.copies
      const failed = this.attempt(() =>
        this.sql.transaction(() => {
          this.deleteFollowing(t, row.key, ver)
          t.delete(row.key)
          if (t.parent) this.follow(t, row.values, -(row.bytes ?? 0) - row.following)
        }),
      )
      if (failed) {
        this.copies.bytes = bytes
        return failed
      }
      this.attachments?.wrote(t.name, row.key, undefined)
      this.copies.keep(t, row, ver)
      this.sql.run(
        'insert into mofu_tombstones values (?, ?, ?, ?, ?, ?, ?)',
        ver,
        t.name,
        JSON.stringify(row.key),
        JSON.stringify(row.gens),
        row.arrival,
        row.visibility && JSON.stringify(row.visibility),
        this.options.now(),
      )
      this.oldestDelete ??= this.options.now()
      return this.took({ table: t.name, version: ver, kind: 'delete', row: row.values })
    }

    const next: Row = { ...row, values: { ...row.values }, wrote: { ...row.wrote }, edited: { ...row.edited } }
    const changed: Write['changed'] = { values: {}, added: {} }
    let refused: Rejected | undefined
    let reset = false
    const put = Object.entries(op.elements ?? {})
    if (!put.every(([, w]) => elementsOf(JSON.stringify(w.added)) && elementsOf(JSON.stringify(w.removed))))
      return rejected('not elements of a set')
    const mapped = Object.entries(op.entries ?? {})
    if (!mapped.every(([, w]) => Object.values(w.set).every(isScalar) && w.removed.every((k) => typeof k === 'string')))
      return rejected('not entries of a map')
    const sent: [string, ColumnDefinition['representation'], { on?: number }, Value, number?][] = [
      ...Object.entries(op.values ?? {}).map(([c, w]) => [c, 'value', w, w.value, w.base] as const),
      // What a set would hold, were it written now: it is written where it is reached, below.
      ...put.map(
        ([c, w]) =>
          [
            c,
            'set',
            w,
            elements(typeof row.values[c] === 'string' ? (row.values[c] as string) : '[]', w.added, w.removed),
          ] as const,
      ),
      // And a map: each key is set or removed, in the order the writes arrive.
      ...mapped.map(
        ([c, w]) =>
          [c, 'map', w, entries(typeof row.values[c] === 'string' ? (row.values[c] as string) : '{}', w.set, w.removed)] as const,
      ),
      ...Object.entries(op.amounts ?? {}).map(([c, w]) => [c, 'counter', w, w.amount] as const),
      ...Object.entries(op.payloads ?? {}).map(([c, w]) => [c, 'payload', w, w.payload] as const),
    ].map((x) => [...x])
    for (const [c, representation, { on }, arriving, base] of sent) {
      const column = t.columns.get(c)
      if (
        !column ||
        t.key.includes(c) ||
        column.representation !== representation ||
        !(representation === 'counter' ? Number.isSafeInteger(arriving) : fits(column, arriving))
      )
        return rejected('not a value of this column')
      const invalid = this.options.validators?.get(t.name)?.get(c)?.(arriving)
      if (invalid) return rejected(invalid.reason)
      if (t.places(c)) {
        if (arriving !== row.values[c]) return rejected('a row stays where it was made')
        continue
      }
      // Written before the column was restarted: it does not reach it.
      if (row.restarted[c] !== on) {
        reset = true
        continue
      }
      const held = row.values[c]!
      // Nothing is in conflict with a set either: each element is put in or taken out, in the order the writes arrive.
      const value =
        representation === 'counter'
          ? sum(held, arriving)
          : representation === 'payload'
            ? this.merge(t, c, held, arriving)
            : representation === 'set' || representation === 'map'
              ? arriving
              : this.resolve(t, c, row, next, arriving, base ?? 0, start, own, identity, op.at)
      if (value === undefined) return rejected('a counter cannot hold the sum')
      if (value instanceof Rejected) {
        // Bytes nobody can read are a fault of the sender's, and no resolution.
        if (representation === 'payload') return rejected(value.reason)
        refused = value
        continue
      }
      if (value === held && next.edited[c] === row.edited[c]) continue
      next.values[c] = value
      if (representation === 'counter') changed.added[c] = arriving as number
      else changed.values[c] = arriving
    }
    // Applied says the change was resolved, not that a value changed.
    const nothing = refused ? rejected(refused.reason) : reset ? { result: 'reset' as const } : applied
    if (Object.keys(changed.values).length + Object.keys(changed.added).length === 0) return nothing
    const answer = check(next.values, changed)
    if (answer instanceof Rejected) return rejected(answer.reason)
    const written = this.wrote(next, row, ver)
    // The check put back what was there.
    return written.length === 0 ? applied : this.save(t, next, written, row, identity)
  }

  /** The columns that now hold another value than they did, or the same value edited later, with the version that wrote them. */
  private wrote(next: Row, before: Row, ver: number): string[] {
    const written = Object.keys(next.values).filter(
      (c) => next.values[c] !== before.values[c] || next.edited[c] !== before.edited[c],
    )
    for (const c of written) next.wrote[c] = ver
    return written
  }
  private failed(error: unknown) {
    ;(this.options.failed ?? console.error)(error)
  }
  /** A mistake of the app's, which its server is told of. The write is refused. */
  private fault(what: string): Rejected {
    this.failed(`mofu: ${what}`)
    return new Rejected(what)
  }
  /** A value that is no document is itself. */
  private merge(t: Table, column: string, here: Value, arriving: Value): Value | Rejected {
    const { representation, format } = t.columns.get(column)!
    if (representation !== 'payload') return arriving
    try {
      return merged(this.formats.get(format!)!, here as string | null, arriving as string | null)
    } catch {
      return new Rejected(`not a document in the format "${format}"`)
    }
  }

  /** When a write was made, as the actor judges it: a clock that runs fast says no more than that it was made now. The app's own are made now. */
  private editedAt(identity: string | null, at: number | undefined): number {
    const now = this.options.now()
    return identity === null || at === undefined ? now : Math.min(at, now)
  }

  /** What a value column is to hold after a write of it. `next` is given the time of the edit, where the column is resolved by it. */
  private resolve(
    t: Table,
    column: string,
    row: Row,
    next: Row,
    incoming: Value,
    base: number,
    start: number,
    own: Own,
    identity: string | null,
    at: number | undefined,
  ): Value | Rejected {
    const resolution = this.options.resolutions?.[t.name]?.[column] ?? overwrite
    const held = row.wrote[column] ?? row.arrival
    // Changed after what the device had seen, and not by this batch or one of its before this.
    const conflict =
      identity !== null && held > base && held <= start && !own.some(([after, through]) => held > after && held <= through)
    if (resolution === 'latestEdit') {
      const edited = this.editedAt(identity, at)
      // A value with no time was written under another resolution: what arrives stands.
      const heldAt = row.edited[column]
      if (conflict && heldAt !== undefined && edited < heldAt)
        return incoming === row.values[column] ? incoming : new Rejected('it was edited later')
      // An edit made having seen another is later than it, whatever the clock says.
      next.edited[column] = Math.max(edited, heldAt ?? edited)
      return incoming
    }
    // A write of the app's on the server is not resolved: it sets the value.
    const value = identity === null ? incoming : resolution({ current: row.values[column]!, incoming, conflict })
    if (value instanceof Rejected) return value
    if (!fits(t.columns.get(column)!, value)) return new Rejected('the resolution gave no value of this column')
    if (value !== incoming) {
      const invalid = this.options.validators?.get(t.name)?.get(column)?.(value)
      if (invalid) return invalid
    }
    // A time is of the value it was kept with.
    if (value !== row.values[column]) delete next.edited[column]
    return value
  }

  private save(t: Table, row: Row, written: string[], before: Row, identity: string | null): Judged {
    if (t.size(row.values) > rowMax) return tooLarge
    const no = this.attachments?.refused(t.name, row.values, written, identity)
    if (no) return rejected(no)
    row.version = this.version + 1
    const failed = this.attempt(() => {
      if (!t.parent) return t.update(row, written)
      row.bytes = sentAs(t, row)
      this.sql.transaction(() => {
        t.update(row, written)
        this.follow(t, row.values, row.bytes! - (before.bytes ?? 0))
      })
    })
    if (failed) return failed
    this.attachments?.wrote(t.name, row.key, row.values)
    this.copies.keep(t, before, row.version)
    return this.took({
      table: t.name,
      version: row.version,
      kind: 'update',
      row: row.values,
      was: Object.fromEntries(written.map((c) => [c, before.values[c]!])),
    })
  }

  /** A write the app's own constraints may refuse. Any other error is not the sender's, and undoes the transaction. */
  private attempt(write: () => void): Judged | undefined {
    try {
      write()
    } catch (e) {
      if (e instanceof TooLarge) return tooLarge
      if (e instanceof TooMuch) return tooMuch
      // SQLite's own bound on a value is far over a row's, and is met first only by a value that large: it is the size all the same.
      // A constraint says `constraint failed`, whatever it is named, and its own bound does not.
      if (/constraint/i.test(String(e))) return rejected('a constraint of the table')
      if (/too big/i.test(String(e))) return tooLarge
      throw e
    }
  }

  /**
   * Counts bytes among what follows each row above one, or takes them away. Where the first of those would then have more following
   * it than may, it throws, and the write is not made. Those rows are not written for it: their versions stand.
   */
  private follow(t: Table, values: Values, bytes: number): void {
    if (bytes === 0) return
    const above: [Table, Row][] = []
    for (let of = t, v = values; of.parent;) {
      const row = of.parentOf(v)
      if (!row) return
      above.push([of.parent, row])
      ;[of, v] = [of.parent, row.values]
    }
    if (bytes > 0 && above.at(-1)![1].following + bytes > this.followingMax) throw new TooMuch()
    for (const [of, row] of above) of.follow(row.key, bytes)
  }

  private took(change: Told): Judged {
    this.version = change.version
    if (!this.options.extension) return applied
    this.telling.changes.push(change)
    const size = sizeOf(change)
    this.telling.sizes.push(size)
    this.telling.bytes += size
    // Told as it grows, so that a large transaction is never held whole. What the extension itself writes waits for its turn.
    if (!this.inExtension && !this.inWhole && this.telling.bytes > this.partBytes) this.tell()
    return applied
  }
  /** Tells the first part of what there is to tell, cut between rows. */
  private tell() {
    const { after, bytes, changes, sizes } = this.telling
    let n = 1
    let told = sizes[0]!
    while (n < sizes.length && told + sizes[n]! <= this.partBytes) told += sizes[n++]!
    const part = changes.slice(0, n)
    const version = part[n - 1]!.version
    this.telling = { after: version, bytes: bytes - told, changes: changes.slice(n), sizes: sizes.slice(n) }
    this.inExtension = true
    try {
      this.options.extension!({ after, version, changes: part })
    } finally {
      this.inExtension = false
    }
  }
  /**
   * Writes that stand together: where `body` gives false, all it did is undone. Nothing of them is told an extension before they
   * stand, and what waited to be told is told first. Says whether it was undone.
   */
  private whole(body: () => boolean): boolean {
    while (this.telling.changes.length > 0) this.tell()
    this.inWhole = true
    try {
      const undone = this.attemptInside(() => {
        if (!body()) throw NOT
      })
      if (undone && undone.error !== NOT) throw undone.error
      return undone !== undefined
    } finally {
      this.inWhole = false
    }
  }
  /** For an extension: what `body` does is undone where it throws, its versions too, and the transaction goes on. Gives what was thrown. */
  attemptInside(body: () => void): { error: unknown } | undefined {
    const { version } = this
    const { bytes } = this.copies
    const telling = { ...this.telling, changes: [...this.telling.changes], sizes: [...this.telling.sizes] }
    const { oldestDelete } = this
    const said = this.saying.length
    try {
      this.sql.transaction(body)
    } catch (error) {
      this.version = version
      this.copies.bytes = bytes
      this.telling = telling
      this.oldestDelete = oldestDelete
      this.saying.length = said
      return { error }
    }
  }

  // ---- what is sent ----

  /**
   * What the rows had come to at `end` since a version, or all they were where that is null, in the order of the versions
   * that last wrote them: the rows and the tombstones say it, and the copies of those written over after `end`. It can be
   * taken up again after any of them, `through`, for as long as a reader holds the moment.
   */
  *changes(since: number | null, through = since ?? 0, end = this.version): Iterable<Sent> {
    // All there is, is all that every device has. Of the other tables each asks for what it wants.
    const tables = [...this.tables.values()].filter((t) => since !== null || t.whole)
    const from = [this.deleted(since, through, end), ...tables.map((t) => this.written(t, since, through, end))]
    const heads = from.map((x) => x.next())
    for (;;) {
      let least = -1
      for (const [i, h] of heads.entries())
        if (!h.done && (least < 0 || h.value.version < (heads[least]!.value as Sent).version)) least = i
      if (least < 0) return
      yield heads[least]!.value as Sent
      heads[least] = from[least]!.next()
    }
  }
  private *deleted(since: number | null, through: number, end: number): Generator<Sent> {
    if (since === null) return
    // A life that began after `since` was never sent.
    for (const d of this.sql.run(
      'select * from mofu_tombstones where version > ? and version <= ? and arrival <= ? order by version',
      through,
      end,
      since,
    )) {
      yield {
        version: d.version as number,
        change: {
          table: d.tab as string,
          key: JSON.parse(d.key as string) as Key,
          gen: (JSON.parse(d.gens as string) as string[])[0]!,
          kind: 'delete',
        },
        visibility: d.visibility === null ? null : (JSON.parse(d.visibility as string) as Visibility),
      }
    }
  }
  private *written(t: Table, since: number | null, through: number, end: number): Generator<Sent> {
    const sent = (row: Row): Sent => ({
      version: row.version,
      change: since === null || row.arrival > since ? inserted(t, row) : updated(t, row, since),
      visibility: row.visibility,
    })
    const copies = this.copies.of(t.name, through, end)
    let copy = copies.next()
    for (const row of t.since(through)) {
      if (row.version > end) break
      for (; !copy.done && copy.value.version < row.version; copy = copies.next()) yield sent(copy.value)
      yield sent(row)
    }
    for (; !copy.done; copy = copies.next()) yield sent(copy.value)
  }

  /**
   * One message to each: all there is, or as much as one message may be, and then the rest as each asks for it. So the
   * actor never holds more of it than a message, however much there is, and does its other work between them. What many
   * are sent alike is written once. `last` is put on the end of it; left out, it is what one hears that was away.
   */
  private send(to: Connection[], place: Place, last?: Last) {
    const { since, end } = place
    const part: { change: Change; visibility: Visibility }[] = []
    let bytes = 0
    let { through } = place
    let more = false
    for (const { version, change, visibility } of to.length === 0 ? [] : this.changes(since, through, end)) {
      const size = sizeOf(change)
      if (bytes > 0 && bytes + size > this.partBytes) {
        more = true
        break
      }
      part.push({ change, visibility })
      bytes += size
      through = version
    }
    // The one list is given to all who are sent all of it, so that it is written for a socket once.
    const all = part.every((c) => c.visibility === null) ? part.map((c) => c.change) : undefined
    for (const c of to) {
      const about = more ? { version: through, more } : { version: end, ...(last ?? this.away(c, end)) }
      const read = !!c.place
      c.place = more ? { ...place, through, asked: this.options.now() } : null
      if (more) this.copies.readers.add(c)
      else this.copies.readers.delete(c)
      if (read) this.copies.release()
      c.send({
        type: 'changes',
        changes: all ?? part.filter((x) => sees(x.visibility, c.identity)).map((x) => x.change),
        ...(since !== null && { after: since }),
        ...about,
      })
      // It has that moment whole. What has changed since is sent as any difference is.
      if (!more && end < this.version) this.read([c], end)
    }
  }
  /** What one hears that was away, or was being sent much: its last batch, once what that wrote has been sent. */
  private away(to: Connection, end: number): Last {
    const { results, ...batch } = this.client(to.client)
    return { caughtUp: true, ...(batch.version <= end && { batch, results }) }
  }

  // ---- what expires ----

  /** Closes whoever has taken too long over a part. It has lost nothing but the parts it had set aside, and begins again as it connects. */
  lapse() {
    for (const c of [...this.copies.readers]) if (c.place!.asked + this.partTimeout <= this.options.now()) this.end(c)
  }
  /** When the next would be closed, if it does not ask: what the host sets its alarm by too. */
  get lapses(): number | undefined {
    return this.copies.readers.size === 0
      ? undefined
      : Math.min(...[...this.copies.readers].map((c) => c.place!.asked)) + this.partTimeout
  }
  private get partTimeout() {
    return this.options.partTimeout ?? 120_000
  }

  /**
   * Drops the tombstones of deletes made before a time, and the results kept for clients since before it. One that a
   * reader is still to be told of stays until it has been, or has lapsed.
   */
  expire(before: number) {
    this.sql.transaction(() => {
      // They are in the order of the deletes, so no more is read than goes, and one.
      const kept = first(this.sql.run('select version from mofu_tombstones where at >= ? order by version limit 1', before))
      const last = first(
        this.sql.run(
          'select max(version) as v from mofu_tombstones where version < ? and version <= ?',
          (kept?.version as number | undefined) ?? Number.MAX_SAFE_INTEGER,
          this.copies.floor,
        ),
      )!.v as number | null
      if (last !== null) {
        this.sql.run('delete from mofu_tombstones where version <= ?', last)
        this.sql.run('update mofu_actor set expired_through = ?', last)
        this.expiredThrough = last
      }
      this.sql.run('update mofu_clients set results = null where at < ? and results is not null', before)
      this.oldestDelete = this.findOldest()
    })
  }
  private findOldest() {
    return first(this.sql.run('select at from mofu_tombstones order by version limit 1'))?.at as number | undefined
  }

  private table(name: string): Table {
    const t = this.tables.get(name)
    if (!t) throw new Error(`no synced table is named "${name}"`)
    return t
  }
}

const AsyncFunction = (async () => {}).constructor
/**
 * Calls a function of the app's that is given a transaction to work in, which ends where it returns. So an async function
 * is refused, and not begun. One that only gives back a promise is found out once it has: what it did is undone, and what it
 * began goes on, outside the transaction.
 */
export function call<A extends unknown[], T>(app: (...given: A) => T, ...given: A): T {
  if (!(app instanceof AsyncFunction)) {
    const made = app(...given)
    if (!(made instanceof Promise)) return made
    made.catch(() => {})
  }
  throw new Error('what runs in a transaction cannot be asynchronous')
}
const sum = (before: Value, amount: Value) => {
  const n = (before as number) + (amount as number)
  return Number.isSafeInteger(n) ? n : undefined
}

const some = <T extends object>(x: T) => (Object.keys(x).length > 0 ? x : undefined)
const isValue = (t: Table, c: string) => t.columns.get(c)!.representation === 'value'
const utf8 = new TextEncoder()
/**
 * What a change is counted as, wherever the core measures one: the bytes of its JSON as UTF-8. It is the core's own measure, of a
 * part, of what follows a row and of what an extension is told. On a socket a change is fewer bytes than this.
 */
const sizeOf = (change: object) => utf8.encode(JSON.stringify(change)).length
/** What a row is counted as in a page, among those that follow another. */
const sentAs = (t: Table, row: Row) => sizeOf(inserted(t, row)) + 1

function inserted(t: Table, row: Row): Extract<Change, { kind: 'insert' }> {
  return {
    table: t.name,
    key: row.key,
    gen: row.gens[0]!,
    kind: 'insert',
    arrival: row.arrival,
    gens: row.gens.length > 1 ? row.gens.slice(1) : undefined,
    values: row.values,
    versions: some(Object.fromEntries(Object.entries(row.wrote).filter(([c]) => isValue(t, c)))),
    restarted: some(row.restarted),
  }
}
function updated(t: Table, row: Row, since: number): Change {
  const written = Object.keys(row.wrote).filter((c) => row.wrote[c]! > since)
  const gens = row.gens.slice(1).filter((_, i) => row.joined[i]! > since)
  return {
    table: t.name,
    key: row.key,
    gen: row.gens[0]!,
    kind: 'update',
    gens: gens.length > 0 ? gens : undefined,
    values: Object.fromEntries(written.map((c) => [c, row.values[c]!])),
    versions: some(Object.fromEntries(written.filter((c) => isValue(t, c)).map((c) => [c, row.wrote[c]!]))),
    restarted: some(Object.fromEntries(Object.entries(row.restarted).filter(([, v]) => v > since))),
  }
}
