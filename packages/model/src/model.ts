// The protocol as a small program: one actor, a few devices, one table.
//
// It follows the three rules of "Confirmed and pending"
// (website/content/docs/architecture/confirmed-and-pending.md):
//
//   1. What the app sees is the confirmed state with the log applied on top.
//   2. One rule for applying a change, used by the actor and by the device.
//   3. Everything the actor sends comes down one line, and each message says
//      the last batch of the device's that it includes.
//
// What is modelled: one full table that is not divided, with two value
// columns (`a` under the rule *last*, `b` under *reject*) and one counter
// (`n`); generations; the log and batches; connecting, catching up and
// restarting; deleted keys and forgetting them; trimming the change log;
// writes of the app's on the server.
//
// What is not, yet: paged and divided tables, rows that go with a parent,
// rows kept from an identity, the app's check, a database put back from a
// copy, an actor that is another, operations of one row joined in a batch.

export type Col = 'a' | 'b'
export const RULE: Record<Col, 'last' | 'reject'> = { a: 'last', b: 'reject' }

type Versioned = { value: number; ver: number }

/**
 * A row. `gens` is its generation, followed by the generations of inserts
 * that met it: a change that names any of them is a change to this row.
 */
export type Row = { gens: number[]; a: Versioned; b: Versioned; n: number }
export type Rows = Map<string, Row>

/** One write of the app's, as a trigger records it. */
export type Op = { seq: number; key: string; gen: number } & (
  | { kind: 'insert'; a: number; b: number; n: number; after?: number; seen: number }
  | { kind: 'set'; col: Col; value: number; base: number }
  | { kind: 'add'; amount: number }
  | { kind: 'delete' }
)

/** What only the actor has: the version a change takes, the version before its batch, and the deleted keys. */
type Authority = { ver: number; start: number; deleted: Map<string, { gens: number[]; version: number }> }

let nextGen = 1
/** Stands for 8 random bytes: never the same twice. */
export const newGeneration = () => nextGen++

const cloneRow = (r: Row): Row => ({ gens: [...r.gens], a: { ...r.a }, b: { ...r.b }, n: r.n })
const cloneRows = (rows: Rows): Rows => new Map([...rows].map(([k, r]) => [k, cloneRow(r)]))
export const show = (rows: Rows) => JSON.stringify([...rows].sort(([x], [y]) => (x < y ? -1 : 1)))

/**
 * Rule 2: how one change is applied to a set of rows.
 *
 * The actor calls it with its authority, and the change is applied for
 * good. A device calls it without, over a copy of its confirmed rows, to
 * work out what the app sees. Returns whether the rows changed.
 */
export function apply(rows: Rows, op: Op, actor?: Authority): boolean {
  const row = rows.get(op.key)
  const write = (r: Row, col: Col, value: number, base: number) => {
    // Changed after what the device had seen, and not by this batch: the column's rule decides.
    if (r[col].ver > base && !(actor && r[col].ver > actor.start) && RULE[col] === 'reject') return false
    r[col] = { value, ver: actor ? actor.ver : r[col].ver }
    return true
  }
  if (op.kind === 'insert') {
    if (row) {
      // Two devices made the same row: this insert met it.
      if (!row.gens.includes(op.gen)) row.gens.push(op.gen)
      write(row, 'a', op.a, 0)
      write(row, 'b', op.b, 0)
      row.n += op.n
      return true
    }
    if (actor) {
      const d = actor.deleted.get(op.key)
      // Made without knowing of the delete.
      if (d && !(op.after !== undefined && d.gens.includes(op.after)) && op.seen < d.version) return false
      actor.deleted.delete(op.key)
    }
    const ver = actor ? actor.ver : 0
    rows.set(op.key, { gens: [op.gen], a: { value: op.a, ver }, b: { value: op.b, ver }, n: op.n })
    return true
  }
  // An update or a delete touches the generation it names and no other.
  if (!row || !row.gens.includes(op.gen)) return false
  if (op.kind === 'set') return write(row, op.col, op.value, op.base)
  if (op.kind === 'add') {
    row.n += op.amount
    return true
  }
  rows.delete(op.key)
  actor?.deleted.set(op.key, { gens: row.gens, version: actor.ver })
  return true
}

// -------------------------------------------------------------- messages

export type Hello = { type: 'hello'; client: number; actor: number | null; cursor: number | null }
export type Push = { type: 'push'; batch: number; ops: Op[] }
export type Up = Hello | Push

/** A row as the actor holds it after a change, or null where it was deleted. */
type Image = { key: string; row: Row | null }

export type Down =
  | { type: 'welcome'; actor: number }
  | {
      type: 'line'
      images: Image[]
      /** The actor's version before these. Absent when the message is the whole actor. */
      after?: number
      version: number
      /** The last batch of this device's that the actor has applied, as of `version`, and the versions it took. */
      batch?: Batch
      caughtUp: boolean
    }

export type Batch = { number: number; after: number; version: number }

export type Socket = { open: boolean; welcomed: boolean; up: Up[]; down: Down[] }

// ---------------------------------------------------------------- actor

type Entry = { after: number; version: number; images: Image[]; client?: number; batch?: number }

export type ServerWrite =
  | { kind: 'insert'; key: string; a: number; b: number; n: number }
  | { kind: 'set'; key: string; col: Col; value: number }
  | { kind: 'add'; key: string; amount: number }
  | { kind: 'delete'; key: string }

export class Actor {
  id = 1
  version = 0
  rows: Rows = new Map()
  deleted = new Map<string, { gens: number[]; version: number }>()
  clients = new Map<number, Batch>()
  log: Entry[] = []
  logStart = 0
  sockets = new Map<number, Socket>()
  /** Not protocol state: what the actor held at each version, and every batch applied. */
  history = new Map<number, string>([[0, show(new Map())]])
  applied: string[] = []
  /** Not protocol state: the life each generation belongs to, each row's life, and changes that went astray. */
  lives = new Map<number, number>()
  born = new Map<string, number>()
  astray: string[] = []

  /** Connecting, then catching up. */
  hello(sock: Socket, h: Hello) {
    const batch = this.clients.get(h.client) ?? { number: 0, after: 0, version: 0 }
    this.clients.set(h.client, batch)
    this.sockets.set(h.client, sock)
    sock.welcomed = true
    sock.down.push({ type: 'welcome', actor: this.id })
    const restart = h.cursor === null || h.actor !== this.id || h.cursor > this.version || h.cursor < this.logStart
    if (restart) {
      const images = [...this.rows].map(([key, row]) => ({ key, row: cloneRow(row) }))
      sock.down.push({ type: 'line', images, version: this.version, batch, caughtUp: true })
      return
    }
    for (const e of this.log) {
      if (e.version > h.cursor!) sock.down.push(this.message(e, h.client))
    }
    sock.down.push({ type: 'line', images: [], after: this.version, version: this.version, batch, caughtUp: true })
  }

  private message(e: Entry, to: number): Down {
    const batch = e.client === to ? { number: e.batch!, after: e.after, version: e.version } : undefined
    return { type: 'line', images: structuredClone(e.images), after: e.after, version: e.version, batch, caughtUp: false }
  }

  /** A batch: applied once, each operation by the one rule. */
  push(clientId: number, p: Push) {
    if (p.batch <= this.clients.get(clientId)!.number) return
    this.applied.push(`${clientId}:${p.batch}`)
    const after = this.version
    const images = p.ops.flatMap((op) => this.change(op, after))
    this.clients.set(clientId, { number: p.batch, after, version: this.version })
    this.record({ after, version: this.version, images, client: clientId, batch: p.batch })
  }

  /** A write of the app's on the server. */
  serverWrite(w: ServerWrite) {
    const row = this.rows.get(w.key)
    if ((w.kind === 'insert') === !!row) return
    const at = { seq: 0, key: w.key, gen: row?.gens[0] ?? newGeneration() }
    // The server writes knowing what it holds: nothing is in conflict, and a deleted key may be made again.
    const op: Op =
      w.kind === 'insert' ? { ...at, kind: 'insert', a: w.a, b: w.b, n: w.n, seen: this.version }
      : w.kind === 'set' ? { ...at, kind: 'set', col: w.col, value: w.value, base: this.version }
      : w.kind === 'add' ? { ...at, kind: 'add', amount: w.amount }
      : { ...at, kind: 'delete' }
    const after = this.version
    const images = this.change(op, after)
    this.record({ after, version: this.version, images })
  }

  private change(op: Op, start: number): Image[] {
    const was = this.rows.has(op.key)
    const mine = was && this.lives.get(op.gen) === this.born.get(op.key)
    if (!apply(this.rows, op, { ver: this.version + 1, start, deleted: this.deleted })) {
      if (mine && (op.kind === 'add' || op.kind === 'delete')) this.astray.push(`${op.kind} of ${op.key} was refused on its own life`)
      return []
    }
    this.version++
    if (op.kind === 'insert') {
      if (!was) this.born.set(op.key, this.version)
      this.lives.set(op.gen, this.born.get(op.key)!)
    } else if (!mine) this.astray.push(`${op.kind} of ${op.key} changed a life it was not made on`)
    this.history.set(this.version, show(this.rows))
    const row = this.rows.get(op.key)
    return [{ key: op.key, row: row ? cloneRow(row) : null }]
  }

  /** One transaction: an entry in the change log, and a message down every line. */
  private record(e: Entry) {
    if (e.version > e.after) this.log.push(e)
    for (const [client, sock] of this.sockets) {
      if (!sock.open || !sock.welcomed) continue
      // A batch that changed nothing is still told to the device that sent it.
      if (e.version > e.after || e.client === client) sock.down.push(this.message(e, client))
    }
  }

  /** Trimming the change log. */
  trim() {
    this.log = []
    this.logStart = this.version
  }

  /** Forgetting deleted keys. */
  forget() {
    this.deleted.clear()
  }
}

// --------------------------------------------------------------- device

export class Device {
  id: number
  actorId: number | null = null
  cursor: number | null = null
  /** The greatest version this device has had from the actor. */
  seen = 0
  /** Rule 1: what the actor has confirmed... */
  confirmed: Rows = new Map()
  /** ...and what the app has changed since, in order. */
  log: Op[] = []
  sent: number | null = null
  lastSeq = 0
  caughtUp = false
  private pushedHere = false

  constructor(id: number) {
    this.id = id
  }

  /** What the app sees: the confirmed rows with the log applied on top. */
  visible(): Rows {
    const rows = cloneRows(this.confirmed)
    for (const op of this.log) apply(rows, op)
    return rows
  }

  // ---- the app's writes, as the triggers record them ----

  insert(key: string, a: number, b: number, n: number) {
    if (this.visible().has(key)) return
    const lastDelete = this.log.findLast((o) => o.key === key && o.kind === 'delete')
    this.log.push({ seq: ++this.lastSeq, key, gen: newGeneration(), kind: 'insert', a, b, n, after: lastDelete?.gen, seen: this.seen })
  }

  set(key: string, col: Col, value: number) {
    const row = this.visible().get(key)
    if (!row) return
    // The edit is made on what the app sees, and that is what it is judged against.
    this.log.push({ seq: ++this.lastSeq, key, gen: row.gens[0]!, kind: 'set', col, value, base: row[col].ver })
  }

  add(key: string, amount: number) {
    const row = this.visible().get(key)
    if (!row) return
    this.log.push({ seq: ++this.lastSeq, key, gen: row.gens[0]!, kind: 'add', amount })
  }

  delete(key: string) {
    const row = this.visible().get(key)
    if (!row) return
    this.log.push({ seq: ++this.lastSeq, key, gen: row.gens[0]!, kind: 'delete' })
  }

  // ---- the socket ----

  connect(sock: Socket) {
    this.caughtUp = false
    this.pushedHere = false
    sock.up.push({ type: 'hello', client: this.id, actor: this.actorId, cursor: this.cursor })
  }

  disconnected() {
    this.caughtUp = false
  }

  /** Sending: the log up to its newest operation, as recorded. */
  push(sock: Socket) {
    if (!this.caughtUp) return
    if (this.sent === null) {
      if (this.log.length === 0) return
      this.sent = this.log[this.log.length - 1]!.seq
    } else if (this.pushedHere) return
    this.pushedHere = true
    sock.up.push({ type: 'push', batch: this.sent, ops: structuredClone(this.log.filter((o) => o.seq <= this.sent!)) })
  }

  receive(m: Down) {
    if (m.type === 'welcome') {
      this.actorId = m.actor
      return
    }
    // Rule 3: one line. A socket keeps its order, so each message follows the last.
    if (m.after === undefined) this.confirmed = new Map()
    else if (m.after !== this.cursor) throw new Error(`a message after ${m.after} reached a device at ${this.cursor}`)
    for (const { key, row } of m.images) {
      if (row) this.confirmed.set(key, row)
      else this.confirmed.delete(key)
    }
    this.cursor = m.version
    this.seen = Math.max(this.seen, m.version)
    const b = m.batch
    if (b) {
      this.log = this.log.filter((o) => o.seq > b.number)
      if (this.sent !== null && this.sent <= b.number) this.sent = null
      // What is left in the log was made on top of what that batch wrote.
      for (const o of this.log) {
        const row = this.confirmed.get(o.key)
        if (o.kind !== 'set' || !row?.gens.includes(o.gen)) continue
        const ver = row[o.col].ver
        if (ver > b.after && ver <= b.version) o.base = Math.max(o.base, ver)
      }
    }
    if (m.caughtUp) this.caughtUp = true
  }
}
