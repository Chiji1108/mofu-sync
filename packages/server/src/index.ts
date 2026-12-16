// The server's core: what one sync actor does with its SQLite. It knows of no host, no socket and no clock but the
// one it is given. Its rules are the protocol's (website/content/docs/spec); the model in packages/model is run beside it.
//
// Built: tables held whole, by the partition and by the page, values and counters, rows that exclude someone, catch-up, full resync,
// tombstones and their expiry, restore. Not built: a check that corrects values, sets, maps and documents, `latestEdit`,
// attachments, presence and broadcast.

import type { Manifest } from '@mofu-sync/definition'
import type { Ask, Batch, Change, ChangeResult, Changes, Hello, Incompatible, Key, Operation, Own, Page, Push, Range, Refused, Result, Value, Values, Welcome } from './messages.ts'
import { Copies, type Place } from './copies.ts'
import { Table, both, fits, sees, visibilityOf, type Row, type Visibility } from './rows.ts'
import { first, type Sql } from './sql.ts'

export type * from './messages.ts'
export type { Sql } from './sql.ts'
export type { Visibility } from './rows.ts'

/** A write refused, with the reason the person is told. */
export class Rejected {
  readonly reason: string
  constructor(reason: string) {
    this.reason = reason
  }
}
/** What a value column holds after a write: a function of what it held, what arrives, and whether the two are in conflict. */
export type Resolution = (write: { current: Value; incoming: Value; conflict: boolean }) => Value | Rejected

/**
 * What an identity may do, or null for nothing. `membership` names which time it was let in: where it is another than the
 * device last connected under, what the device has not sent is handed back to the app there, and not sent.
 */
export type Access = 'read' | 'write' | { access: 'read' | 'write'; membership?: string } | null

/** One change of a device's, as the app's check is given it. Null for a row that is not there. */
export type Write = { table: string; identity: string; before: Values | null; after: Values | null }
/** What a check answers: nothing, to take it as it is; a refusal; or whom a new row is for. */
export type Answer = void | Rejected | { exclude?: string[]; include?: string[] }

/** One row a transaction changed, for whoever is told of every change. `was` has what the columns written held before. */
export type Told = { table: string; version: number } & ({ kind: 'insert'; row: Values } | { kind: 'update'; row: Values; was: Values } | { kind: 'delete'; row: Values })
/** What one transaction changed, or a part of it: the version before it and the version after it, under one epoch. */
export type Entry = { epoch: number; after: number; version: number; changes: Told[] }

export type Options = {
  sql: Sql
  manifest: Manifest
  /** How the writes of a value column are resolved, by table and column. One that is not named is written over. */
  resolutions?: Record<string, Record<string, Resolution>>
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
  /** 16 random bytes, as text. */
  newActorId: () => string
  /** The actor's clock, in milliseconds. */
  now: () => number
  /** The most rows read for one page, by table: 50 of a paged table and 1,000 of another, where it is not said. A page is also no larger than a message. */
  pageSize?: Record<string, number>
  /** How large a message is let grow, and a part of what an extension is told. */
  partBytes?: number
  /** How long one that is sent much may take over a part before its connection is closed, in milliseconds. */
  partTimeout?: number
  /** How much may be kept, in bytes of UTF-8, of rows written over while they are being sent. Past it whoever holds most back is closed. */
  copiesMaxBytes?: number
}

/** Someone connected. `send` is given each message as JSON; `close` ends the connection. */
export interface Connection {
  readonly client: string
  readonly identity: string
  /** Set as it is welcomed: who it was let in as, and the digest of its definition. */
  as?: { identity: string; contract: string }
  /** Set while it is being sent more than a message holds. */
  place: Place | null
  send(message: string): void
  close(): void
}

const overwrite: Resolution = ({ incoming }) => incoming
const gone = { result: 'gone' } as const
const applied = { result: 'applied' } as const
const rejected = (reason?: string) => ({ result: 'rejected' as const, reason })
type Last = Pick<Changes, 'caughtUp' | 'batch' | 'results'>
type Sent = { version: number; change: Change; visibility: Visibility }
type Judged = { result: ChangeResult; reason?: string }

export class Core {
  /** The actor's id, its epoch and its version, as they are in its database. */
  id = ''
  epoch = 0
  version = 0
  /** When the oldest delete still remembered was made, by the actor's clock: what the host sets its alarm by. */
  oldestDelete: number | undefined
  private expiredThrough = 0
  private options: Options
  private sql: Sql
  private tables: Map<string, Table>
  private connected = new Map<string, Connection>()
  private partBytes: number
  private copies: Copies
  /** In a transaction: what there is to tell an extension. */
  private open = false
  private telling: { after: number; bytes: number; changes: Told[]; sizes: number[] } = { after: 0, bytes: 0, changes: [], sizes: [] }
  private inExtension = false
  /** In a transaction: whose access is to be looked at once it has committed. */
  private rechecks = new Set<string>()

  constructor(options: Options) {
    this.options = options
    this.sql = options.sql
    this.partBytes = options.partBytes ?? 1_000_000
    this.copies = new Copies(this.sql)
    this.tables = new Map(options.manifest.tables.map((t) => [t.name, new Table(this.sql, t)]))
    for (const t of options.manifest.tables) {
      const not = t.columns.some((c) => (c.representation !== 'value' && c.representation !== 'counter') || c.type === 'blob' || c.attachment)
      if (not) throw new Error(`"${t.name}" is synced in a way this server does not have yet`)
      if (!t.follows) continue
      const child = this.table(t.name)
      child.parent = this.table(t.follows.table)
      child.parent.followed.push(child)
    }
  }

  /**
   * The actor starts. `epoch` is the one kept outside it. One greater than it remembers means it was restored: it is
   * another actor from here on, and whoever was connected before is to be closed by the host. Says whether it is another.
   */
  start(epoch: number): boolean {
    return this.sql.transaction(() => {
      this.sql.run(`create table if not exists mofu_actor (one integer primary key check (one = 1), id text not null, epoch integer not null, expired_through integer not null)`)
      // Kept in the order of the deletes, which is the order catch-up reads them in and the order they expire in.
      this.sql.run(`create table if not exists mofu_tombstones (version integer primary key, tab text not null, key text not null, gens text not null, arrival integer not null, visibility text, at integer not null)`)
      this.sql.run(`create index if not exists mofu_tombstones_key on mofu_tombstones (tab, key)`)
      this.sql.run(`create table if not exists mofu_clients (client text primary key, batch integer not null, after integer not null, version integer not null, results text, at integer not null) without rowid`)
      for (const t of this.tables.values()) t.setUp()
      this.copies.setUp()
      const was = first(this.sql.run('select * from mofu_actor'))
      const another = !was || epoch > (was.epoch as number)
      this.id = another ? this.options.newActorId() : (was.id as string)
      this.epoch = another ? epoch : (was.epoch as number)
      this.expiredThrough = (was?.expired_through as number | undefined) ?? 0
      if (another) this.sql.run('insert or replace into mofu_actor values (1, ?, ?, ?)', this.id, this.epoch, this.expiredThrough)
      // The version is not stored: whatever took the last one, a row or a delete, has it. So a change writes no counter.
      const deleted = first(this.sql.run('select max(version) as v from mofu_tombstones'))!.v as number | null
      this.version = Math.max(this.expiredThrough, deleted ?? 0, ...[...this.tables.values()].map((t) => t.greatest()))
      this.oldestDelete = this.findOldest()
      return another && !!was
    })
  }

  // ---- devices ----

  /** Connecting, then catching up: all of it one reading of the actor. */
  hello(to: Connection, hello: Hello): void {
    const earlier = this.connected.get(hello.client)
    if (earlier && earlier !== to) this.end(earlier)
    // The database is another's than who is asking: neither is sent what is the other's.
    if (hello.account !== to.identity) return this.refuse(to, 'unauthenticated')
    const may = this.access(to.identity)
    if (!may) return this.refuse(to, 'refused')
    if (!(this.options.takes?.(hello.contract) ?? true)) {
      to.send(JSON.stringify({ type: 'incompatible' } satisfies Incompatible))
      return to.close()
    }
    // What the device holds was sent to someone else, is of another actor, or may have a row it would not be told is gone.
    const fullResync = hello.cursor === null || hello.actor !== this.id || hello.cursor < this.expiredThrough || hello.syncedIdentity !== may.identity
    to.as = { identity: may.identity, contract: hello.contract }
    this.connected.set(to.client, to)
    to.send(JSON.stringify({ type: 'welcome', actor: this.id, identity: may.identity, version: this.version, lastBatch: this.client(hello.client).number, fullResync } satisfies Welcome))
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
      console.error(e)
    }
    return void this.end(c)
  }
  private refuse(c: Connection, reason: Refused['reason']) {
    c.send(JSON.stringify({ type: 'refused', reason } satisfies Refused))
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
   * It is called once, after `start`. What was copied for one that is no longer among them is let go.
   */
  resume(connections: Connection[]) {
    for (const c of connections) {
      this.connected.set(c.client, c)
      if (c.place) this.copies.readers.add(c)
      if (this.still(c) && !(this.options.takes?.(c.as!.contract) ?? true)) this.end(c)
    }
    this.copies.release()
  }
  closed(connection: Connection) {
    if (this.connected.get(connection.client) === connection) this.connected.delete(connection.client)
    if (this.copies.readers.delete(connection)) this.copies.release()
  }
  get connections(): number {
    return this.connected.size
  }
  get inTransaction(): boolean {
    return this.open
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
    this.transaction(() => {
      for (const op of push.ops) {
        const { result, reason } = may.writes ? this.apply(op, after, from.identity, {}, push.own) : rejected('only reading is allowed here')
        results.push(reason === undefined ? [op.seq, result] : [op.seq, result, reason])
      }
      // What an extension writes after it is no part of the batch: the device has not seen that.
      batch.version = this.version
      this.sql.run('insert or replace into mofu_clients values (?, ?, ?, ?, ?, ?)', from.client, batch.number, after, batch.version, JSON.stringify(results), this.options.now())
    }, { from, batch, results })
  }

  private client(client: string): Batch & { results?: Result[] } {
    const c = first(this.sql.run('select * from mofu_clients where client = ?', client))
    if (!c) return { number: 0, after: 0, version: 0, results: [] }
    return { number: c.batch as number, after: c.after as number, version: c.version as number, results: c.results === null ? undefined : (JSON.parse(c.results as string) as Result[]) }
  }

  /**
   * Rows a device does not hold, as they are now. It has been sent every change up to now, but where it is being sent parts: then
   * it keeps the page aside until what it is sent has come as far.
   */
  ask(from: Connection, ask: Ask): void {
    if (!this.still(from)) return
    const t = this.table(ask.table)
    if (t.whole || t.parent) throw new Error(`"${t.name}" is ${t.parent ? 'sent with the rows it follows' : 'held whole'}, and is not asked for`)
    const page: Omit<Page, 'rows'> = { type: 'page', request: ask.request, ranges: [], version: this.version }
    /** The rows as JSON, each written once and not held beside it: many may follow one. */
    let rows = ''
    /** Puts a row in the page with all that follow it, where the device may see it and there is room. The first always has room. */
    const put = (row: Row): boolean => {
      let more = rows
      for (const [of, r] of this.family(t, row, from.identity)) {
        more += (more && ',') + JSON.stringify(inserted(of, r))
        if (rows && more.length > this.partBytes) return false
      }
      rows = more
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
    from.send(`{"rows":[${rows}],${JSON.stringify(page).slice(1)}`)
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
      if (child.followed.length > 0 || this.copies.readers.size > 0) {
        for (const row of child.following(key)) {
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
    this.write({ kind: 'insert', table, key: this.table(table).key.map((c) => values[c] ?? null), gen, values, seen: this.version }, visibility)
  }
  /** Sets value columns, and adds to counters. Nothing is in conflict with it and no resolution is asked. */
  update(table: string, key: Key, values: Values, amounts: Record<string, number> = {}) {
    const row = this.held(table, key)
    const on = (c: string) => row.restarted[c]
    this.write({
      kind: 'update', table, key, gen: row.gens[0]!,
      values: Object.fromEntries(Object.entries(values).map(([c, value]) => [c, { value, base: this.version, on: on(c) }])),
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
      for (const c of Object.keys(values)) if (t.places(c) || !t.columns.has(c) || !fits(t.columns.get(c)!, values[c]!)) throw new Error(`"${c}" cannot be restarted at that value`)
      const ver = this.version + 1
      for (const [c, value] of Object.entries(values)) {
        row.values[c] = value
        row.wrote[c] = row.restarted[c] = ver
      }
      this.save(t, row, Object.keys(values), before)
    })
  }
  private held(table: string, key: Key): Row {
    const row = this.table(table).get(key)
    if (!row) throw new Error(`${table} has no row ${JSON.stringify(key)}`)
    return row
  }
  private write(op: Omit<Extract<Operation, { kind: 'insert' }>, 'seq'> | Omit<Extract<Operation, { kind: 'update' }>, 'seq'> | Omit<Extract<Operation, { kind: 'delete' }>, 'seq'>, visibility?: { exclude?: string[]; include?: string[] }) {
    this.transaction(() => {
      const { result, reason } = this.apply({ ...op, seq: 0 } as Operation, this.version, null, visibility)
      if (result !== 'applied') throw new Error(`${op.kind} of ${op.table} ${JSON.stringify(op.key)} was ${result}${reason ? `: ${reason}` : ''}`)
    })
  }

  /**
   * Several writes as one transaction: where `body` throws, none is kept. One inside another joins it, and is kept or not as that is. The extension is
   * told at its end, and the devices once it has committed.
   */
  transaction(body: () => void | undefined, push?: { from: Connection; batch: Batch; results: Result[] }): void {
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
      throw e
    } finally {
      this.open = false
    }
    for (const identity of this.rechecks) this.recheck(identity)
    this.rechecks.clear()
    const { from, batch, results } = push ?? {}
    // One still being sent something large comes to these too, in its own time.
    const others = [...this.connected.values()].filter((c) => c !== from && !c.place)
    if (this.version > after) this.read(others, after, {})
    // A batch that changed nothing is still answered.
    if (from && !from.place && this.connected.get(from.client) === from) this.read([from], after, { batch, results })
    while (this.copies.bytes > (this.options.copiesMaxBytes ?? 1_000_000_000) && this.copies.readers.size > 0) {
      this.end([...this.copies.readers].reduce((x, y) => (y.place!.through < x.place!.through ? y : x)))
    }
  }

  // ---- the one rule ----

  /**
   * How one change is applied. `start` is the version before its batch, and `identity` null for a write of the app's on
   * the server. `own` is the push's.
   */
  private apply(op: Operation, start: number, identity: string | null, said: { exclude?: string[]; include?: string[] } = {}, own: Own = []): Judged {
    const t = this.tables.get(op.table)
    if (!t?.isKey(op.key)) return rejected('no such table or key')
    const row = t.get(op.key)
    // A row the sender is not sent is, for the sender, a row that is not there.
    const hidden = row && identity !== null && !sees(row.visibility, identity)
    const ver = this.version + 1
    const check = (after: Values | null): Answer => (identity === null || !this.options.check ? said : call(this.options.check, { table: t.name, identity, before: row?.values ?? null, after }))

    if (op.kind === 'insert') {
      const given = Object.entries(op.values)
      if (!given.every(([c, v]) => t.columns.has(c) && fits(t.columns.get(c)!, v)) || t.key.some((c, i) => c in op.values && op.values[c] !== op.key[i])) return rejected('not values of this table')
      const values: Values = { ...op.values, ...Object.fromEntries(t.key.map((c, i) => [c, op.key[i]!])) }
      if (hidden) return gone
      const parent = t.parent && t.parentOf(values)
      if (t.parent && (!parent || (identity !== null && !(sees(parent.visibility, identity) && parent.gens.includes(op.parent!))))) return gone
      /** Whom the row is for: those the check says, and of them who is sent the one it follows. */
      const of = (answer: Answer) => both(visibilityOf((answer as Exclude<Answer, Rejected>) ?? {}), parent?.visibility ?? null)
      if (row) {
        if (given.some(([c, v]) => t.places(c) && v !== row.values[c])) return rejected('the row is there, in another place')
        // Two devices made one row: this insert is coalesced into it. It was made knowing of no row, so of no generation
        // of a column: it does not reach one the server has restarted.
        const next: Row = { ...row, values: { ...row.values }, gens: [...row.gens], joined: [...row.joined], wrote: { ...row.wrote } }
        const written: string[] = []
        for (const [c, v] of given) {
          if (t.places(c) || row.restarted[c] !== undefined) continue
          const value = t.columns.get(c)!.representation === 'counter' ? sum(row.values[c]!, v) : this.resolve(t, c, row, v, 0, start, [], identity)
          if (value === undefined) return rejected('a counter cannot hold the sum')
          if (value instanceof Rejected || value === row.values[c]) continue
          next.values[c] = value
          next.wrote[c] = ver
          written.push(c)
        }
        const answer = check(next.values)
        if (answer instanceof Rejected) return rejected(answer.reason)
        // Two inserts are one row only where they are sent to the same identities.
        if (JSON.stringify(of(answer)) !== JSON.stringify(row.visibility)) return rejected('the row is there, for others')
        if (!row.gens.includes(op.gen)) {
          next.gens.push(op.gen)
          next.joined.push(ver)
        } else if (written.length === 0) return applied
        return this.save(t, next, written, row)
      }
      const deleted = first(this.sql.run('select gens, version from mofu_tombstones where tab = ? and key = ? order by version desc limit 1', t.name, JSON.stringify(op.key)))
      // Made without knowing of the delete.
      if (deleted && identity !== null && !(op.after !== undefined && (JSON.parse(deleted.gens as string) as string[]).includes(op.after)) && op.seen < (deleted.version as number)) return gone
      const answer = check(values)
      if (answer instanceof Rejected) return rejected(answer.reason)
      const visibility = of(answer)
      // A writer is always sent its own row: a check that says otherwise is refused, not mended.
      if (identity !== null && !sees(visibility, identity)) return rejected('the check leaves the writer out')
      const made: Row = { key: op.key, values, arrival: ver, version: ver, visibility, gens: [op.gen], joined: [], wrote: {}, restarted: {} }
      return this.attempt(() => t.insert(made)) ?? this.took({ table: t.name, version: ver, kind: 'insert', row: values })
    }

    // An update or a delete touches the generation it names and no other.
    if (!row || hidden || !row.gens.includes(op.gen)) return gone
    if (op.kind === 'delete') {
      const answer = check(null)
      if (answer instanceof Rejected) return rejected(answer.reason)
      const { bytes } = this.copies
      const failed = this.attempt(() => this.sql.transaction(() => {
        this.deleteFollowing(t, row.key, ver)
        t.delete(row.key)
      }))
      if (failed) {
        this.copies.bytes = bytes
        return failed
      }
      this.copies.keep(t, row, ver)
      this.sql.run('insert into mofu_tombstones values (?, ?, ?, ?, ?, ?, ?)', ver, t.name, JSON.stringify(row.key), JSON.stringify(row.gens), row.arrival, row.visibility && JSON.stringify(row.visibility), this.options.now())
      this.oldestDelete ??= this.options.now()
      return this.took({ table: t.name, version: ver, kind: 'delete', row: row.values })
    }

    const next: Row = { ...row, values: { ...row.values }, wrote: { ...row.wrote } }
    const written: string[] = []
    let refused: Rejected | undefined
    let reset = false
    const all = [...Object.entries(op.values ?? {}), ...Object.entries(op.amounts ?? {})] as [string, { value?: Value; amount?: number; base?: number; on?: number }][]
    for (const [c, w] of all) {
      const column = t.columns.get(c)
      const counter = 'amount' in w
      if (!column || t.key.includes(c) || (column.representation === 'counter') !== counter || !(counter ? Number.isSafeInteger(w.amount) : fits(column, w.value!))) return rejected('not a value of this column')
      if (t.places(c)) {
        if (w.value !== row.values[c]) return rejected('a row stays where it was made')
        continue
      }
      // Written before the column was restarted: it does not reach it.
      if (row.restarted[c] !== w.on) {
        reset = true
        continue
      }
      const value = counter ? sum(row.values[c]!, w.amount!) : this.resolve(t, c, row, w.value!, w.base ?? 0, start, own, identity)
      if (value === undefined) return rejected('a counter cannot hold the sum')
      if (value instanceof Rejected) {
        refused = value
        continue
      }
      if (value === row.values[c]) continue
      next.values[c] = value
      next.wrote[c] = ver
      written.push(c)
    }
    // Applied says the change was resolved, not that a value changed.
    if (written.length === 0) return refused ? rejected(refused.reason) : reset ? { result: 'reset' } : applied
    const answer = check(next.values)
    if (answer instanceof Rejected) return rejected(answer.reason)
    return this.save(t, next, written, row)
  }

  private resolve(t: Table, column: string, row: Row, incoming: Value, base: number, start: number, own: Own, identity: string | null): Value | Rejected {
    // A write of the app's on the server is not resolved: it sets the value.
    if (identity === null) return incoming
    const held = row.wrote[column] ?? row.arrival
    // Changed after what the device had seen, and not by this batch or one of its before this.
    const conflict = held > base && held <= start && !own.some(([after, through]) => held > after && held <= through)
    const value = (this.options.resolutions?.[t.name]?.[column] ?? overwrite)({ current: row.values[column]!, incoming, conflict })
    return value instanceof Rejected || fits(t.columns.get(column)!, value) ? value : new Rejected('the resolution gave no value of this column')
  }

  private save(t: Table, row: Row, written: string[], before: Row): Judged {
    row.version = this.version + 1
    const failed = this.attempt(() => t.update(row, written))
    if (failed) return failed
    this.copies.keep(t, before, row.version)
    return this.took({ table: t.name, version: row.version, kind: 'update', row: row.values, was: Object.fromEntries(written.map((c) => [c, before.values[c]!])) })
  }

  /** A write the app's own constraints may refuse. Any other error is not the sender's, and undoes the transaction. */
  private attempt(write: () => void): Judged | undefined {
    try {
      write()
    } catch (e) {
      if (!/constraint|too big/i.test(String(e))) throw e
      return rejected('a constraint of the table, or the size of a row')
    }
  }

  private took(change: Told): Judged {
    this.version = change.version
    if (!this.options.extension) return applied
    this.telling.changes.push(change)
    const size = JSON.stringify(change).length
    this.telling.sizes.push(size)
    this.telling.bytes += size
    // Told as it grows, so that a large transaction is never held whole. What the extension itself writes waits for its turn.
    if (!this.inExtension && this.telling.bytes > this.partBytes) this.tell()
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
      this.options.extension!({ epoch: this.epoch, after, version, changes: part })
    } finally {
      this.inExtension = false
    }
  }
  /** For an extension: what `body` does is undone where it throws, its versions too, and the transaction goes on. Gives what was thrown. */
  attemptInside(body: () => void): { error: unknown } | undefined {
    const { version } = this
    const { bytes } = this.copies
    const telling = { ...this.telling, changes: [...this.telling.changes], sizes: [...this.telling.sizes] }
    try {
      this.sql.transaction(body)
    } catch (error) {
      this.version = version
      this.copies.bytes = bytes
      this.telling = telling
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
      for (const [i, h] of heads.entries()) if (!h.done && (least < 0 || h.value.version < (heads[least]!.value as Sent).version)) least = i
      if (least < 0) return
      yield heads[least]!.value as Sent
      heads[least] = from[least]!.next()
    }
  }
  private *deleted(since: number | null, through: number, end: number): Generator<Sent> {
    if (since === null) return
    // A life that began after `since` was never sent.
    for (const d of this.sql.run('select * from mofu_tombstones where version > ? and version <= ? and arrival <= ? order by version', through, end, since)) {
      yield {
        version: d.version as number,
        change: { table: d.tab as string, key: JSON.parse(d.key as string) as Key, gen: (JSON.parse(d.gens as string) as string[])[0]!, kind: 'delete' },
        visibility: d.visibility === null ? null : (JSON.parse(d.visibility as string) as Visibility),
      }
    }
  }
  private *written(t: Table, since: number | null, through: number, end: number): Generator<Sent> {
    const sent = (row: Row): Sent => ({ version: row.version, change: since === null || row.arrival > since ? inserted(t, row) : updated(t, row, since), visibility: row.visibility })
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
    const part: { json: string; visibility: Visibility }[] = []
    let bytes = 0
    let { through } = place
    let more = false
    for (const { version, change, visibility } of to.length === 0 ? [] : this.changes(since, through, end)) {
      const json = JSON.stringify(change)
      if (bytes > 0 && bytes + json.length > this.partBytes) {
        more = true
        break
      }
      part.push({ json, visibility })
      bytes += json.length
      through = version
    }
    const all = part.every((c) => c.visibility === null) ? part.map((c) => c.json).join(',') : undefined
    for (const c of to) {
      const about = more ? { version: through, more } : { version: end, ...(last ?? this.away(c, end)) }
      const read = !!c.place
      c.place = more ? { ...place, through, asked: this.options.now() } : null
      if (more) this.copies.readers.add(c)
      else this.copies.readers.delete(c)
      if (read) this.copies.release()
      c.send(`{"changes":[${all ?? part.filter((x) => sees(x.visibility, c.identity)).map((x) => x.json).join(',')}],${JSON.stringify({ type: 'changes', ...(since !== null && { after: since }), ...about }).slice(1)}`)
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
    return this.copies.readers.size === 0 ? undefined : Math.min(...[...this.copies.readers].map((c) => c.place!.asked)) + this.partTimeout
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
      const last = first(this.sql.run('select max(version) as v from mofu_tombstones where version < ? and version <= ?', (kept?.version as number | undefined) ?? Number.MAX_SAFE_INTEGER, this.copies.floor))!.v as number | null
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
function inserted(t: Table, row: Row): Extract<Change, { kind: 'insert' }> {
  return {
    table: t.name, key: row.key, gen: row.gens[0]!, kind: 'insert', arrival: row.arrival,
    gens: row.gens.length > 1 ? row.gens.slice(1) : undefined, values: row.values,
    versions: some(Object.fromEntries(Object.entries(row.wrote).filter(([c]) => isValue(t, c)))), restarted: some(row.restarted),
  }
}
function updated(t: Table, row: Row, since: number): Change {
  const written = Object.keys(row.wrote).filter((c) => row.wrote[c]! > since)
  const gens = row.gens.slice(1).filter((_, i) => row.joined[i]! > since)
  return {
    table: t.name, key: row.key, gen: row.gens[0]!, kind: 'update', gens: gens.length > 0 ? gens : undefined,
    values: Object.fromEntries(written.map((c) => [c, row.values[c]!])),
    versions: some(Object.fromEntries(written.filter((c) => isValue(t, c)).map((c) => [c, row.wrote[c]!]))),
    restarted: some(Object.fromEntries(Object.entries(row.restarted).filter(([, v]) => v > since))),
  }
}
