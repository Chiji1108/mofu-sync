// The protocol as a small program: one actor, a few devices, three tables.
//
// It follows the three rules of "Confirmed and pending"
// (website/content/docs/architecture/(synchronization)/confirmed-and-pending.md):
//
//   1. What the app sees is the confirmed state with the log applied on top.
//   2. One rule for applying a change, used by the actor and by the device.
//   3. Everything the actor sends comes down one line, and each message says
//      the last batch of the device's that it includes.
//
// The tables:
//
//   t  held whole by every device;
//   m  divided by an unchanging column (`part`) and paged: a device holds
//      the partitions it wants, and ranges of each;
//   c  each row goes with a row of m, and is held with it.
//
// Every table has two value columns (`a` under the rule *last*, `b` under
// *reject*), one counter (`n`) and one column that merges (`doc`). The
// document is a set of numbers and merging is their union: it stands for
// any document where merging in any order, or twice, gives the same.
//
// Also modelled: generations; rows kept from an identity; the app's check
// refusing a change; batches and what became of each operation; connecting,
// catching up and restarting; pages; deleted keys and forgetting them;
// trimming the change log; writes of the app's on the server; a device and
// an actor put back from a copy, the actor's epoch being kept outside it; a
// database that connects as someone else; the actor handing its entries on,
// and a reader that keeps its rows from them; what is passed on and not
// stored, a presence and a broadcast.
//
// Not modelled: operations of one row joined in a batch, a restart sent in
// several messages, schemas, an older socket of the same client.

export type Table = 't' | 'm' | 'c'
export type Col = 'a' | 'b'
export const RULE: Record<Col, 'last' | 'reject'> = { a: 'last', b: 'reject' }
/** How many rows the actor sends in a page. */
export const PAGE = 2

type Versioned = { value: number; ver: number }
type Parent = { key: string; gen: number }

/**
 * A row. `gens` is its generation, followed by the generations of inserts
 * that met it: a change that names any of them is a change to this row.
 * `arrival`, `part`, `parent` and `kept` are its place, and never change.
 * `kept` is the actor's alone; a device never sees it.
 */
export type Row = { gens: number[]; a: Versioned; b: Versioned; n: number; doc: number[]; arrival: number; part?: string; parent?: Parent; kept: number[] }
export type Rows = Map<string, Row>
export type Db = Record<Table, Rows>

/** One write of the app's, as a trigger records it. `bad` stands for a change the app's check will refuse. */
export type Op = { seq: number; table: Table; key: string; gen: number; bad?: boolean } & (
  | { kind: 'insert'; a: number; b: number; n: number; doc: number[]; after?: number; seen: number; part?: string; parent?: Parent; keep: number[] }
  | { kind: 'set'; col: Col; value: number; base: number }
  | { kind: 'add'; amount: number }
  /** What the app's document holds that the confirmed one does not. In a device's log it is empty: it is worked out when it is sent. */
  | { kind: 'merge'; part: number[] }
  | { kind: 'delete' }
)

/** Merging two documents. */
export const merge = (held: number[], arriving: number[]) => [...new Set([...held, ...arriving])].sort((x, y) => x - y)

/** What the actor sends of a change it applied. */
export type Change = { table: Table; key: string; gen: number } & (
  | { kind: 'insert'; row: Row }
  /** `doc` is a part to merge in: what the actor was sent, passed on as it came. */
  | { kind: 'update'; a?: Versioned; b?: Versioned; n?: number; doc?: number[]; met?: number }
  | { kind: 'delete' }
)

export type Verdict = 'applied' | 'rejected' | 'gone'
type Outcome = { verdict: Verdict; change?: Change }

type Deleted = { gens: number[]; version: number }

/** What only the actor has. `identity` is null for a write of the app's on the server. */
type Authority = { ver: number; start: number; identity: number | null; deleted: Record<Table, Map<string, Deleted>> }

let nextGen = 1
/** Stands for 8 random bytes: never the same twice. */
export const newGeneration = () => nextGen++

export const emptyDb = (): Db => ({ t: new Map(), m: new Map(), c: new Map() })
const wire = (r: Row): Row => ({ ...structuredClone(r), kept: [] })
export const show = (rows: Rows) =>
  JSON.stringify([...rows].sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, r]) => [k, r.gens, r.a, r.b, r.n, r.doc, r.arrival, r.part ?? null, r.parent ?? null]))

/**
 * Rule 2: how one change is applied.
 *
 * The actor calls it with its authority, and the change is applied for
 * good. A device calls it without, over a copy of its confirmed rows, to
 * work out what the app sees.
 */
export function apply(db: Db, op: Op, actor?: Authority): Outcome {
  const rows = db[op.table]
  const row = rows.get(op.key)
  const at = { table: op.table, key: op.key }
  // A row kept from the sender is, for the sender, a row that is not there.
  const hidden = (r: { kept: number[] }) => !!actor && actor.identity !== null && r.kept.includes(actor.identity)
  const write = (r: Row, col: Col, value: number, base: number) => {
    // Changed after what the device had seen, and not by this batch: the column's rule decides.
    if (r[col].ver > base && !(actor && r[col].ver > actor.start) && RULE[col] === 'reject') return false
    r[col] = { value, ver: actor ? actor.ver : r[col].ver }
    return true
  }
  if (op.kind === 'insert') {
    let parent: Row | undefined
    if (op.parent) {
      parent = db.m.get(op.parent.key)
      if (!parent || hidden(parent) || !parent.gens.includes(op.parent.gen)) return { verdict: 'gone' }
    }
    if (row) {
      if (hidden(row)) return { verdict: 'gone' }
      // Two devices made the same row: this insert met it. A row's place does not change.
      if (row.part !== op.part || row.parent?.key !== op.parent?.key) return { verdict: 'rejected' }
      if (actor && op.bad) return { verdict: 'rejected' }
      const met = row.gens.includes(op.gen) ? undefined : op.gen
      if (met !== undefined) row.gens.push(met)
      const change: Extract<Change, { kind: 'update' }> = { ...at, gen: row.gens[0]!, kind: 'update', met }
      if (write(row, 'a', op.a, 0)) change.a = { ...row.a }
      if (write(row, 'b', op.b, 0)) change.b = { ...row.b }
      row.n += op.n
      change.n = row.n
      row.doc = merge(row.doc, op.doc)
      change.doc = [...op.doc]
      return { verdict: 'applied', change }
    }
    if (actor) {
      const d = actor.deleted[op.table].get(op.key)
      // Made without knowing of the delete.
      if (d && !(op.after !== undefined && d.gens.includes(op.after)) && op.seen < d.version) return { verdict: 'gone' }
      if (op.bad) return { verdict: 'rejected' }
      actor.deleted[op.table].delete(op.key)
    }
    const ver = actor ? actor.ver : 0
    const kept = actor ? [...new Set([...op.keep, ...(parent?.kept ?? [])])] : []
    const made: Row = { gens: [op.gen], a: { value: op.a, ver }, b: { value: op.b, ver }, n: op.n, doc: merge([], op.doc), arrival: ver, part: op.part, parent: op.parent && { ...op.parent }, kept }
    rows.set(op.key, made)
    return { verdict: 'applied', change: { ...at, gen: op.gen, kind: 'insert', row: wire(made) } }
  }
  // An update or a delete touches the generation it names and no other.
  if (!row || hidden(row) || !row.gens.includes(op.gen)) return { verdict: 'gone' }
  if (actor && op.bad) return { verdict: 'rejected' }
  const gen = row.gens[0]!
  if (op.kind === 'set') {
    if (!write(row, op.col, op.value, op.base)) return { verdict: 'rejected' }
    return { verdict: 'applied', change: { ...at, gen, kind: 'update', [op.col]: { ...row[op.col] } } }
  }
  if (op.kind === 'add') {
    row.n += op.amount
    return { verdict: 'applied', change: { ...at, gen, kind: 'update', n: row.n } }
  }
  if (op.kind === 'merge') {
    // Nothing is in conflict with a merge: it is never judged against a base.
    row.doc = merge(row.doc, op.part)
    return { verdict: 'applied', change: { ...at, gen, kind: 'update', doc: [...op.part] } }
  }
  rows.delete(op.key)
  // The rows that go with it go with it.
  if (op.table === 'm') for (const [k, c] of db.c) if (c.parent!.key === op.key) db.c.delete(k)
  actor?.deleted[op.table].set(op.key, { gens: row.gens, version: actor.ver })
  return { verdict: 'applied', change: { ...at, gen, kind: 'delete' } }
}

// -------------------------------------------------------------- messages

/** `identity` stands for what the app's request says; `heldAs` is the identity the device took its rows under. */
export type Hello = { type: 'hello'; client: number; identity: number; heldAs: number; actor: number | null; cursor: number | null }
export type Push = { type: 'push'; batch: number; ops: Op[] }
/** Rows of m the device does not hold: the newest of a partition, those before an arrival, or one by its key. */
export type Ask = { type: 'ask'; part?: string; which: 'newest' | { before: number } | { key: string } }
/**
 * Something passed on and not stored: a presence, which replaces the last
 * this speaker said (null takes it away), or an event, said once. A socket
 * may speak for several speakers: the tabs that share it. `bad` and `keep`
 * stand for the answer of the app's check: refused, or not sent to these.
 */
export type Say = { type: 'say'; bad?: boolean; keep: number[] } & ({ speaker: number; presence: number | null } | { event: number })
export type Up = Hello | Push | Ask | Say

/** A batch of a device's, and the versions it took. */
export type Batch = { number: number; after: number; version: number }
/** Arrivals after one version and up to another; `through` is null for a head, which reaches the cursor. */
export type Range = { after: number; through: number | null }

export type Down =
  | { type: 'welcome'; actor: number; restart: boolean }
  | {
      type: 'line'
      changes: Change[]
      /** The actor's version before these. Absent when the message is the actor as it stands. */
      after?: number
      version: number
      /** The last batch of this device's that the actor has applied, as of `version`. */
      batch?: Batch
      /** What became of each operation of that batch, by its seq. */
      verdicts?: [number, Verdict][]
      caughtUp: boolean
    }
  /** What a socket said, with who it speaks for: that is the actor's word. `conn` names the socket; a server's broadcast has neither. */
  | { type: 'said'; conn: number; identity: number; speaker: number; presence: number | null }
  | { type: 'said'; identity: number | null; event: number }
  | { type: 'page'; which: Ask['which']; rows: { table: Table; key: string; row: Row }[]; ranges: ({ part: string } & Range)[]; version: number }

/** `conn` and `presences` are what the actor keeps with a socket: a number for it, and the last presence of each speaker with whom it is kept from. */
export type Socket = { open: boolean; welcomed: boolean; identity: number; up: Up[]; down: Down[]; lastPush?: Push; conn: number; presences: Record<number, { value: number; kept: number[] }> }

// ---------------------------------------------------------------- actor

type Entry = { after: number; version: number; changes: { change: Change; kept: number[] }[]; client?: number; batch?: number }
type Client = Batch & { verdicts: [number, Verdict][] }

export type ServerWrite = { table: Table; key: string } & (
  | { kind: 'insert'; a: number; b: number; n: number; doc: number[]; part: string; parentKey: string; keep: number[] }
  | { kind: 'set'; col: Col; value: number }
  | { kind: 'add'; amount: number }
  | { kind: 'merge'; part: number[] }
  | { kind: 'delete' }
)

/**
 * What the actor hands on, outside itself. Every record names the actor
 * and its epoch, and the versions before and after it.
 */
export type Rec = { actor: number; epoch: number; before: number; version: number } & (
  | { kind: 'entry'; changes: { change: Change; kept: number[] }[] }
  | { kind: 'skipped' }
  | { kind: 'born' }
)

let nextActorId = 2

export class Actor {
  id = 1
  /** Kept outside the actor and told to it: raised when the actor is put back from a copy. */
  epoch = 0
  /** The id last said to be born, and the version up to which entries have been handed on. */
  bornAs: number | null = null
  handed = 0
  version = 0
  db: Db = emptyDb()
  deleted: Record<Table, Map<string, Deleted>> = { t: new Map(), m: new Map(), c: new Map() }
  clients = new Map<number, Client>()
  log: Entry[] = []
  logStart = 0
  sockets = new Map<number, Socket>()
  nextConn = 1

  // Not protocol state: what the checks are made against.
  /** What the actor held at each version. */
  history = new Map<number, Db>([[0, emptyDb()]])
  /** Every operation applied, and what became of it. */
  outcomes = new Map<string, Verdict>()
  twice: string[] = []
  /** The life each generation belongs to, each row's life, and changes that went astray. */
  lives = new Map<number, number>()
  born = new Map<string, number>()
  astray: string[] = []
  /** Whom each row is kept from, by its generation, and what was sent to one of them. */
  keptOf = new Map<number, number[]>()
  leaks: string[] = []
  /** What has been merged into each life of a row, and what of it the row no longer holds. */
  mergedInto = new Map<string, number[]>()
  lost: string[] = []

  private send(sock: Socket, m: Down) {
    if (m.type === 'said') return void sock.down.push(m)
    const gens = m.type === 'line' ? m.changes.map((c) => c.gen) : m.type === 'page' ? m.rows.map((r) => r.row.gens[0]!) : []
    for (const g of gens) if (this.keptOf.get(g)?.includes(sock.identity)) this.leaks.push(`a row kept from identity ${sock.identity} was sent to it`)
    sock.down.push(m)
  }

  private visible(identity: number) {
    return (r: { kept: number[] }) => !r.kept.includes(identity)
  }

  /**
   * Before the actor sends anything out, it is told its epoch. One greater
   * than it remembers means it was put back from a copy: it is another actor
   * from here on.
   */
  wake(epoch: number) {
    if (epoch <= this.epoch) return
    this.epoch = epoch
    this.id = nextActorId++
    this.handed = this.version
  }

  /** The records after `handed`. The caller says how far the call got with `handedTo`. */
  handOn(): { records: Rec[]; to: number } {
    const at = { actor: this.id, epoch: this.epoch }
    const records: Rec[] = []
    if (this.bornAs !== this.id) records.push({ ...at, kind: 'born', before: this.handed, version: this.handed })
    let from = this.handed
    // Entries trimmed before they were handed on: the actor says so itself.
    if (this.logStart > from) {
      records.push({ ...at, kind: 'skipped', before: from, version: this.logStart })
      from = this.logStart
    }
    for (const e of this.log) if (e.version > from) records.push({ ...at, kind: 'entry', before: e.after, version: e.version, changes: structuredClone(e.changes) })
    return { records, to: this.version }
  }

  handedTo(version: number) {
    this.bornAs = this.id
    this.handed = version
  }

  /** Connecting, then catching up. */
  hello(sock: Socket, h: Hello) {
    const c = this.clients.get(h.client) ?? { number: 0, after: 0, version: 0, verdicts: [] }
    // What the device holds was sent to someone else: rows may have been kept from one of the two.
    const restart = h.cursor === null || h.actor !== this.id || h.cursor > this.version || h.cursor < this.logStart || h.heldAs !== h.identity
    this.clients.set(h.client, c)
    this.sockets.set(h.client, sock)
    sock.identity = h.identity
    sock.welcomed = true
    sock.conn = this.nextConn++
    sock.presences = {}
    this.send(sock, { type: 'welcome', actor: this.id, restart })
    // Who is here already, as each last said.
    for (const other of this.others(sock)) {
      for (const [speaker, p] of Object.entries(other.presences)) {
        if (!p.kept.includes(sock.identity)) this.send(sock, { type: 'said', conn: other.conn, identity: other.identity, speaker: Number(speaker), presence: p.value })
      }
    }
    const batch = { number: c.number, after: c.after, version: c.version }
    if (restart) {
      // Tables held whole are sent; of the others a device asks for what it wants.
      const changes = [...this.db.t].filter(([, r]) => this.visible(h.identity)(r)).map(([key, r]): Change => ({ table: 't', key, gen: r.gens[0]!, kind: 'insert', row: wire(r) }))
      this.send(sock, { type: 'line', changes, version: this.version, batch, verdicts: c.verdicts, caughtUp: true })
      return
    }
    for (const e of this.log) if (e.version > h.cursor!) this.send(sock, this.message(e, h.client, sock))
    this.send(sock, { type: 'line', changes: [], after: this.version, version: this.version, batch, verdicts: c.verdicts, caughtUp: true })
  }

  private message(e: Entry, to: number, sock: Socket): Down {
    const own = e.client === to
    const changes = e.changes.filter((c) => this.visible(sock.identity)(c)).map((c) => structuredClone(c.change))
    const batch = own ? { number: e.batch!, after: e.after, version: e.version } : undefined
    const verdicts = own && this.clients.get(to)!.number === e.batch ? this.clients.get(to)!.verdicts : undefined
    return { type: 'line', changes, after: e.after, version: e.version, batch, verdicts, caughtUp: false }
  }

  private others(sock: Socket) {
    return [...this.sockets.values()].filter((s) => s !== sock && s.open && s.welcomed)
  }

  /** What a socket says is passed on to the others and not stored: no version, no entry in the change log. */
  say(sock: Socket, m: Say) {
    if (m.bad) return
    if ('event' in m) {
      for (const other of this.others(sock)) if (!m.keep.includes(other.identity)) this.send(other, { type: 'said', identity: sock.identity, event: m.event })
      return
    }
    const was = sock.presences[m.speaker]
    if (m.presence === null) delete sock.presences[m.speaker]
    else sock.presences[m.speaker] = { value: m.presence, kept: m.keep }
    const at = { type: 'said' as const, conn: sock.conn, identity: sock.identity, speaker: m.speaker }
    for (const other of this.others(sock)) {
      const sees = m.presence !== null && !m.keep.includes(other.identity)
      if (sees) this.send(other, { ...at, presence: m.presence })
      // One who was sent the last and is not sent this one is told it is gone.
      else if (was && !was.kept.includes(other.identity)) this.send(other, { ...at, presence: null })
    }
  }

  /** The app's server says something once, to whoever is connected. */
  broadcast(event: number) {
    for (const sock of this.sockets.values()) if (sock.open && sock.welcomed) this.send(sock, { type: 'said', identity: null, event })
  }

  /** A socket closed: its presences go with it, and those who were sent them are told. */
  closed(sock: Socket) {
    for (const [speaker, p] of Object.entries(sock.presences)) {
      for (const other of this.others(sock)) {
        if (!p.kept.includes(other.identity)) this.send(other, { type: 'said', conn: sock.conn, identity: sock.identity, speaker: Number(speaker), presence: null })
      }
    }
    sock.presences = {}
  }

  /** A batch: applied once, each operation by the one rule. */
  push(clientId: number, p: Push) {
    const c = this.clients.get(clientId)!
    if (p.batch <= c.number) return
    const after = this.version
    const verdicts: [number, Verdict][] = []
    const changes = p.ops.flatMap((op) => {
      const id = `${clientId}:${op.seq}`
      if (this.outcomes.has(id)) this.twice.push(`operation ${id} was applied twice`)
      const { verdict, changes } = this.change(op, after, this.sockets.get(clientId)!.identity)
      this.outcomes.set(id, verdict)
      verdicts.push([op.seq, verdict])
      return changes
    })
    this.clients.set(clientId, { number: p.batch, after, version: this.version, verdicts })
    this.record({ after, version: this.version, changes, client: clientId, batch: p.batch })
  }

  /** A write of the app's on the server. */
  serverWrite(w: ServerWrite) {
    const row = this.db[w.table].get(w.key)
    if ((w.kind === 'insert') === !!row) return
    const at = { seq: 0, table: w.table, key: w.key, gen: row?.gens[0] ?? newGeneration() }
    // The server writes knowing what it holds: nothing is in conflict, and a deleted key may be made again.
    let op: Op
    if (w.kind === 'insert') {
      const p = w.table === 'c' ? this.db.m.get(w.parentKey) : undefined
      if (w.table === 'c' && !p) return
      op = { ...at, kind: 'insert', a: w.a, b: w.b, n: w.n, doc: w.doc, seen: this.version, part: w.table === 'm' ? w.part : undefined, parent: p && { key: w.parentKey, gen: p.gens[0]! }, keep: w.keep }
    } else if (w.kind === 'set') op = { ...at, kind: 'set', col: w.col, value: w.value, base: this.version }
    else if (w.kind === 'add') op = { ...at, kind: 'add', amount: w.amount }
    else if (w.kind === 'merge') op = { ...at, kind: 'merge', part: w.part }
    else op = { ...at, kind: 'delete' }
    const after = this.version
    const { changes } = this.change(op, after, null)
    this.record({ after, version: this.version, changes })
  }

  private change(op: Op, start: number, identity: number | null) {
    const id = `${op.table}/${op.key}`
    const before = this.db[op.table].get(op.key)
    const there = !!before && !(identity !== null && before.kept.includes(identity))
    const mine = there && this.lives.get(op.gen) === this.born.get(id)
    const kept = before?.kept
    const { verdict, change } = apply(this.db, op, { ver: this.version + 1, start, identity, deleted: this.deleted })
    if (!change) {
      if (verdict === 'gone' && mine && op.kind !== 'insert') this.astray.push(`${op.kind} of ${id} was refused on its own life`)
      return { verdict, changes: [] }
    }
    this.version++
    this.history.set(this.version, structuredClone(this.db))
    if (change.kind === 'insert') {
      this.born.set(id, this.version)
      this.keptOf.set(op.gen, this.db[op.table].get(op.key)!.kept)
    }
    // Nothing merged into a row is lost while the row lives.
    const life = `${id}@${this.born.get(id)}`
    const part = op.kind === 'insert' ? op.doc : op.kind === 'merge' ? op.part : []
    const all = merge(this.mergedInto.get(life) ?? [], part)
    this.mergedInto.set(life, all)
    const now = this.db[op.table].get(op.key)
    if (now && all.some((x) => !now.doc.includes(x))) this.lost.push(`${id} no longer holds something merged into it`)
    if (op.kind === 'insert') this.lives.set(op.gen, this.born.get(id)!)
    else if (!mine) this.astray.push(`${op.kind} of ${id} changed a life it was not made on`)
    return { verdict, changes: [{ change, kept: kept ?? this.db[op.table].get(op.key)!.kept }] }
  }

  /** One transaction: an entry in the change log, and a message down every line. */
  private record(e: Entry) {
    if (e.version > e.after) this.log.push(e)
    for (const [client, sock] of this.sockets) {
      if (!sock.open || !sock.welcomed) continue
      // A batch that changed nothing is still told to the device that sent it.
      if (e.version > e.after || e.client === client) this.send(sock, this.message(e, client, sock))
    }
  }

  /** Rows of m a device asked for, with the rows that go with them, and the ranges they are all of. */
  ask(sock: Socket, q: Ask) {
    const see = this.visible(sock.identity)
    const all = [...this.db.m].filter(([, r]) => see(r)).sort(([, x], [, y]) => y.arrival - x.arrival)
    let found: [string, Row][]
    const ranges: ({ part: string } & Range)[] = []
    if (typeof q.which === 'object' && 'key' in q.which) {
      const key = q.which.key
      found = all.filter(([k]) => k === key)
      for (const [, r] of found) ranges.push({ part: r.part!, after: r.arrival - 1, through: r.arrival })
    } else {
      const upTo = q.which === 'newest' ? this.version : q.which.before
      const older = all.filter(([, r]) => r.part === q.part && r.arrival <= upTo)
      found = older.slice(0, PAGE)
      ranges.push({ part: q.part!, after: older[PAGE]?.[1].arrival ?? 0, through: q.which === 'newest' ? null : upTo })
    }
    const rows = found.flatMap(([key, r]) => [
      { table: 'm' as const, key, row: wire(r) },
      ...[...this.db.c].filter(([, c]) => c.parent!.key === key && see(c)).map(([k, c]) => ({ table: 'c' as const, key: k, row: wire(c) })),
    ])
    this.send(sock, { type: 'page', which: q.which, rows, ranges, version: this.version })
  }

  /** Trimming the change log. */
  trim() {
    this.log = []
    this.logStart = this.version
  }

  /** Forgetting deleted keys. */
  forget() {
    for (const d of Object.values(this.deleted)) d.clear()
  }
}

// --------------------------------------------------------------- device

export type Told = Verdict | 'removed'

export class Device {
  id: number
  /** Who the app says this database is, and who it was when it took what it holds. */
  identity: number
  heldAs: number
  actorId: number | null = null
  cursor: number | null = null
  /** The greatest version this device has had from the actor. */
  seen = 0
  /** Rule 1: what the actor has confirmed... */
  confirmed: Db = emptyDb()
  /** ...and what the app has changed since, in order. */
  log: Op[] = []
  sent: number | null = null
  lastSeq = 0
  /** The device's clock, set by the world. */
  clock = 0
  /** Partitions of m the app wants, and the ranges held of each. */
  wanted = new Set<string>()
  ranges = new Map<string, Range[]>()
  caughtUp = false
  pushedHere = false
  askedHere = new Set<string>()
  /** What the app has been told became of its operations. */
  told: [number, Told][] = []
  /** The app's own document of each row the log merges into, by table, key and generation: all it has written there. */
  wrote = new Map<string, number[]>()
  /** Not kept in the database: what this device says of itself, by speaker; what it last heard of the others; and events heard. */
  mine: Record<number, { value: number; keep: number[]; bad?: boolean }> = {}
  others: Record<string, { identity: number; value: number }> = {}
  heard: { identity: number | null; event: number }[] = []
  welcomed = false

  constructor(id: number, identity: number) {
    this.id = id
    this.identity = this.heldAs = identity
  }

  /** What the app sees: the confirmed rows with the log applied on top. */
  visible(): Db {
    const db = structuredClone(this.confirmed)
    for (const op of this.logged()) apply(db, op)
    return db
  }

  /**
   * The log as it would be sent now. A merge says what the app's document
   * holds and the confirmed one does not: the trigger recorded only that
   * the document was written, and one document cannot be told apart into
   * what each write added.
   */
  logged(): Op[] {
    return this.log.map((op) => {
      if (op.kind !== 'merge') return op
      const row = this.confirmed[op.table].get(op.key)
      const held = row?.gens.includes(op.gen) ? row.doc : []
      return { ...op, part: (this.wrote.get(`${op.table}/${op.key}/${op.gen}`) ?? []).filter((x) => !held.includes(x)) }
    })
  }

  holds(part: string, arrival: number) {
    return (this.ranges.get(part) ?? []).some((r) => arrival > r.after && (r.through === null || arrival <= r.through))
  }

  private head(part: string) {
    return (this.ranges.get(part) ?? []).some((r) => r.through === null)
  }

  // ---- the app's writes, as the triggers record them ----

  private next() {
    return (this.lastSeq = Math.max(this.lastSeq + 1, this.clock))
  }

  insert(table: Table, key: string, v: { a: number; b: number; n: number; doc: number[]; part: string; parentKey: string; keep: number[]; bad?: boolean }) {
    const db = this.visible()
    if (db[table].has(key)) return
    const p = table === 'c' ? db.m.get(v.parentKey) : undefined
    if (table === 'c' && !p) return
    const lastDelete = this.log.findLast((o) => o.table === table && o.key === key && o.kind === 'delete')
    this.log.push({
      seq: this.next(), table, key, gen: newGeneration(), bad: v.bad, kind: 'insert', a: v.a, b: v.b, n: v.n, doc: v.doc,
      after: lastDelete?.gen, seen: this.seen, part: table === 'm' ? v.part : undefined, parent: p && { key: v.parentKey, gen: p.gens[0]! },
      keep: v.keep.filter((i) => i !== this.identity),
    })
  }

  set(table: Table, key: string, col: Col, value: number, bad?: boolean) {
    const row = this.visible()[table].get(key)
    if (!row) return
    // The edit is made on what the app sees, and that is what it is judged against.
    this.log.push({ seq: this.next(), table, key, gen: row.gens[0]!, bad, kind: 'set', col, value, base: row[col].ver })
  }

  add(table: Table, key: string, amount: number, bad?: boolean) {
    const row = this.visible()[table].get(key)
    if (row) this.log.push({ seq: this.next(), table, key, gen: row.gens[0]!, bad, kind: 'add', amount })
  }

  /**
   * The app wrote its document. The trigger records only that it did; what
   * is sent is worked out when it is sent. Here that is the same thing: the
   * part the app's document holds and the confirmed one does not.
   */
  merge(table: Table, key: string, part: number[], bad?: boolean) {
    const row = this.visible()[table].get(key)
    if (!row) return
    const id = `${table}/${key}/${row.gens[0]}`
    this.wrote.set(id, merge(this.wrote.get(id) ?? [], part))
    this.log.push({ seq: this.next(), table, key, gen: row.gens[0]!, bad, kind: 'merge', part: [] })
  }

  delete(table: Table, key: string, bad?: boolean) {
    const row = this.visible()[table].get(key)
    if (row) this.log.push({ seq: this.next(), table, key, gen: row.gens[0]!, bad, kind: 'delete' })
  }

  // ---- what the device holds of m ----

  private drop(part: string) {
    for (const [k, r] of this.confirmed.m) {
      if (r.part !== part || this.holds(part, r.arrival)) continue
      this.confirmed.m.delete(k)
      for (const [ck, c] of this.confirmed.c) if (c.parent!.key === k) this.confirmed.c.delete(ck)
    }
  }

  want(part: string) {
    this.wanted.add(part)
  }

  /** Let go of a partition. Nothing is said to the actor. */
  unwant(part: string) {
    this.wanted.delete(part)
    this.ranges.delete(part)
    this.askedHere.delete(part)
    this.drop(part)
  }

  /** Let go of everything of a partition but its head. */
  letGo(part: string) {
    this.ranges.set(part, (this.ranges.get(part) ?? []).filter((r) => r.through === null))
    this.drop(part)
  }

  // ---- the socket ----

  connect(sock: Socket) {
    this.caughtUp = false
    this.pushedHere = false
    this.askedHere = new Set()
    sock.up.push({ type: 'hello', client: this.id, identity: this.identity, heldAs: this.heldAs, actor: this.actorId, cursor: this.cursor })
  }

  disconnected() {
    this.caughtUp = false
    this.welcomed = false
    // Whoever was here is not known to be here now.
    this.others = {}
  }

  /** Say where this speaker is, or with null that it is nowhere. It is said now if connected, and again on each connection. */
  present(sock: Socket | undefined, speaker: number, value: number | null, keep: number[], bad?: boolean) {
    if (value === null) delete this.mine[speaker]
    else this.mine[speaker] = { value, keep, bad }
    if (sock && this.welcomed) sock.up.push({ type: 'say', speaker, presence: value, keep, bad })
  }

  /** Say something once. Not connected, it is dropped. */
  shout(sock: Socket | undefined, event: number, keep: number[], bad?: boolean) {
    if (sock && this.welcomed) sock.up.push({ type: 'say', event, keep, bad })
  }

  /** Sending: the log up to its newest operation, as recorded. And asking for the partitions wanted and not held. */
  push(sock: Socket) {
    if (!this.caughtUp) return
    for (const part of this.wanted) {
      if (this.head(part) || this.askedHere.has(part)) continue
      this.askedHere.add(part)
      sock.up.push({ type: 'ask', part, which: 'newest' })
    }
    if (this.sent === null) {
      if (this.log.length === 0) return
      this.sent = this.log[this.log.length - 1]!.seq
    } else if (this.pushedHere) return
    this.pushedHere = true
    sock.up.push({ type: 'push', batch: this.sent, ops: structuredClone(this.logged().filter((o) => o.seq <= this.sent!)) })
  }

  /** Ask for the rows before the oldest held of a partition. */
  older(sock: Socket, part: string) {
    const from = Math.min(...(this.ranges.get(part) ?? []).map((r) => r.after))
    if (this.caughtUp && from > 0 && from !== Infinity) sock.up.push({ type: 'ask', part, which: { before: from } })
  }

  /** Ask for one row by its key. */
  fetch(sock: Socket, key: string) {
    if (this.caughtUp) sock.up.push({ type: 'ask', which: { key } })
  }

  receive(m: Down, sock?: Socket) {
    if (m.type === 'said') {
      if ('event' in m) this.heard.push({ identity: m.identity, event: m.event })
      else if (m.presence === null) delete this.others[`${m.conn}:${m.speaker}`]
      else this.others[`${m.conn}:${m.speaker}`] = { identity: m.identity, value: m.presence }
      return
    }
    if (m.type === 'welcome') {
      this.welcomed = true
      // A presence is said again on each connection: the actor kept it only with the socket that closed.
      for (const [speaker, p] of Object.entries(this.mine)) sock?.up.push({ type: 'say', speaker: Number(speaker), presence: p.value, keep: p.keep, bad: p.bad })
      if (m.actor !== this.actorId) {
        // What the device knew of versions was another actor's.
        this.seen = 0
        for (const o of this.log) {
          if (o.kind === 'set') o.base = 0
          if (o.kind === 'insert') o.seen = 0
        }
      }
      this.actorId = m.actor
      // A device told to restart has nothing to continue from. It keeps its rows until the actor's arrive.
      if (m.restart) this.cursor = null
      return
    }
    if (m.type === 'page') {
      if (m.version !== this.cursor) throw new Error(`a page as of ${m.version} reached a device at ${this.cursor}`)
      if (m.which === 'newest' && !this.wanted.has(m.ranges[0]!.part)) return
      for (const { table, key, row } of m.rows) this.confirmed[table].set(key, row)
      for (const { part, ...range } of m.ranges) this.ranges.set(part, join([...(this.ranges.get(part) ?? []), range]))
      return
    }
    // Rule 3: one line. A socket keeps its order, so each message follows the last.
    if (m.after === undefined) {
      // The actor as it stands: what the device held is replaced.
      this.confirmed = emptyDb()
      this.ranges = new Map()
      this.heldAs = this.identity
    } else if (m.after !== this.cursor) throw new Error(`a message after ${m.after} reached a device at ${this.cursor}`)
    for (const c of m.changes) this.write(c)
    this.cursor = m.version
    this.seen = Math.max(this.seen, m.version)
    const b = m.batch
    if (b) {
      const verdicts = new Map(m.verdicts ?? [])
      for (const o of this.log) if (o.seq <= b.number) this.told.push([o.seq, verdicts.get(o.seq) ?? 'removed'])
      this.log = this.log.filter((o) => o.seq > b.number)
      if (this.sent !== null && this.sent <= b.number) this.sent = null
      // A document no operation in the log merges into is the confirmed one: what the app wrote there is in it, or was refused.
      for (const id of this.wrote.keys()) if (!this.log.some((o) => o.kind === 'merge' && `${o.table}/${o.key}/${o.gen}` === id)) this.wrote.delete(id)
      // What is left in the log was made on top of what that batch wrote.
      for (const o of this.log) {
        const row = this.confirmed[o.table].get(o.key)
        if (o.kind !== 'set' || !row?.gens.includes(o.gen)) continue
        const ver = row[o.col].ver
        if (ver > b.after && ver <= b.version) o.base = Math.max(o.base, ver)
      }
    }
    if (m.caughtUp) this.caughtUp = true
  }

  /** Write a change into the confirmed rows, if it is of a row the device holds. */
  private write(c: Change) {
    const rows = this.confirmed[c.table]
    const row = rows.get(c.key)
    if (c.kind === 'insert') {
      if (row) throw new Error(`an insert of ${c.table}/${c.key} reached a device that has the row`)
      const p = c.row.parent && this.confirmed.m.get(c.row.parent.key)
      if (c.table === 't' || (c.table === 'm' && this.head(c.row.part!)) || (c.table === 'c' && p?.gens.includes(c.row.parent!.gen))) rows.set(c.key, c.row)
      return
    }
    if (!row || !row.gens.includes(c.gen)) {
      if (c.table === 't') throw new Error(`a change to t/${c.key} reached a device that does not have the row`)
      return
    }
    if (c.kind === 'delete') {
      rows.delete(c.key)
      if (c.table === 'm') for (const [k, child] of this.confirmed.c) if (child.parent!.key === c.key) this.confirmed.c.delete(k)
      return
    }
    if (c.met !== undefined) row.gens.push(c.met)
    if (c.a) row.a = c.a
    if (c.b) row.b = c.b
    if (c.n !== undefined) row.n = c.n
    // A part is merged into what is held, never put in its place.
    if (c.doc) row.doc = merge(row.doc, c.doc)
  }
}

/** Ranges of one partition that touch or overlap become one. */
function join(ranges: Range[]): Range[] {
  const end = (r: Range) => r.through ?? Infinity
  const out: Range[] = []
  for (const r of [...ranges].sort((x, y) => x.after - y.after)) {
    const last = out[out.length - 1]
    if (last && r.after <= end(last)) {
      if (end(r) > end(last)) last.through = r.through
    } else out.push({ ...r })
  }
  return out
}

// --------------------------------------------------------------- reader

/**
 * What follows the records an actor hands on and keeps the actor's rows:
 * a projection. It is a device that holds everything and has no log.
 */
export class Reader {
  epoch = -1
  reached = 0
  db: Db = emptyDb()
  private held: Rec[] = []

  /** `whole` asks the actor for all it holds, as `since` does. */
  read(r: Rec, whole: () => { epoch: number; version: number; db: Db }) {
    if (r.epoch < this.epoch) return
    if (r.epoch > this.epoch || r.kind === 'born' || (r.kind === 'skipped' && r.version > this.reached)) {
      // An actor not heard from, one that is another, or entries that will never come.
      if (r.epoch === this.epoch && r.kind === 'born') return
      const w = whole()
      this.epoch = w.epoch
      this.reached = w.version
      this.db = structuredClone(w.db)
      this.held = []
      return
    }
    if (r.kind !== 'entry') return
    this.held.push(r)
    for (let next; (next = this.held.find((h) => h.before === this.reached)); ) {
      for (const { change: c, kept } of (next as Extract<Rec, { kind: 'entry' }>).changes) {
        const rows = this.db[c.table]
        if (c.kind === 'insert') rows.set(c.key, { ...structuredClone(c.row), kept })
        else if (c.kind === 'delete') {
          rows.delete(c.key)
          if (c.table === 'm') for (const [k, child] of this.db.c) if (child.parent!.key === c.key) this.db.c.delete(k)
        } else {
          const row = rows.get(c.key)!
          if (c.a) row.a = c.a
          if (c.b) row.b = c.b
          if (c.n !== undefined) row.n = c.n
          if (c.doc) row.doc = merge(row.doc, c.doc)
          if (c.met !== undefined) row.gens.push(c.met)
        }
      }
      this.reached = next.version
    }
    this.held = this.held.filter((h) => h.version > this.reached)
  }
}
