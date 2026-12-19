// The protocol as a small program: one actor, a few devices, three tables.
//
// It follows the three rules of "Confirmed and pending"
// (website/content/docs/architecture/(synchronization)/confirmed-and-pending.md):
//
//   1. What the app sees is the confirmed state with the outbox applied on top.
//   2. One rule for applying a change, used by the actor and by the device.
//   3. Everything the actor sends comes down one line, and each message says
//      the last batch of the device's that it includes.
//
// The tables:
//
//   t  held whole by every device;
//   m  partitioned by an unchanging column (`part`) and paged: a device holds
//      the partitions it wants, and ranges of each;
//   c  each row follows a row of m, and is held with it.
//
// Every table has two value columns (`a` and `b`), one counter (`n`), one
// set (`s`) and one column that merges (`doc`). How a value column's writes are resolved
// is the actor's alone (`Actor.rules`: *overwrite*, *reject*, *latestEdit*, *first*, and for `a`, which is never null as `b` may be, *max* or *min*);
// a device does not know it, and shows what its app wrote until the actor
// answers. A write that changes nothing takes no version, and under
// *latestEdit* what a column holds is its value and the time of its edit. The
// document is a set of numbers and merging is their union: it stands for
// any document where merging in any order, or twice, gives the same.
//
// Also modelled: generations; a column restarted by the server, which starts a generation of the column that writes made before it do not reach; rows with a visibility (all, all but some, or only some identities); the app's check
// refusing a change; batches and the outcome of each operation; connecting,
// catch-up and full resync; pages; tombstones and their expiry;
// writes of the app's on the server; a device and
// an actor set back in time and told of it, and the device
// going on as a new client where it finds that it was; a
// database that connects as someone else; the actor telling a stream what its rows have come to,
// and a projection that keeps its rows from that; what is relayed and not
// stored, a presence and a broadcast.
//
// Not modelled: operations of one row joined in a batch, a fullResync sent in
// several messages, schemas, an older socket of the same client, an actor
// restored that has told a stream of its rows.

export type Table = 't' | 'm' | 'c'
export type Col = 'a' | 'b'
/** Every column of a row: two value columns, a counter, a set and a merging document. */
export type Column = Col | 'n' | 's' | 'm' | 'doc'
/** One write of a value column, as its resolution is given it. */
type Resolving = { current: Value; incoming: Value; conflict: boolean }
const refused = Symbol('refused')
/** How the actor resolves a write to a value column: a function of what is held and what arrives, which gives the value to hold or refuses the write. */
const resolutions = {
  overwrite: ({ incoming }: Resolving) => incoming,
  reject: ({ incoming, conflict }: Resolving) => (conflict ? refused : incoming),
  first: ({ current, incoming }: Resolving) => current ?? incoming,
  max: ({ current, incoming }: Resolving) => Math.max(current!, incoming!),
  min: ({ current, incoming }: Resolving) => Math.min(current!, incoming!),
}
/** `latestEdit` is no such function: it needs the time of each edit, which the actor keeps for it. */
export type Resolution = keyof typeof resolutions | 'latestEdit'
export type Rules = Record<Col, Resolution>
/** How many rows the actor sends in a page. */
export const PAGE = 2

/** What a value column holds. Only `b` may be null. */
export type Value = number | null
type Versioned = { value: Value; ver: number }

/**
 * Who is sent a row: everyone, everyone but some identities, or some
 * identities only. The app's check says it when the row is inserted, and
 * nothing changes it while the row lives.
 */
export type Visibility = { type: 'all' } | { type: 'exclude' | 'include'; identities: number[] }
export const everyone: Visibility = { type: 'all' }
export const sees = (v: Visibility, identity: number) => v.type === 'all' || (v.type === 'include') === v.identities.includes(identity)
const tidy = (xs: number[]) => [...new Set(xs)].sort((x, y) => x - y)
/** What a check said, as a visibility. Excluding no one is everyone. */
export const visibilityOf = (said: { exclude: number[]; include?: number[] }): Visibility =>
  said.include ? { type: 'include', identities: tidy(said.include) } : said.exclude.length > 0 ? { type: 'exclude', identities: tidy(said.exclude) } : everyone
/** Who sees a row that follows a parent: those who see both. */
const both = (x: Visibility, y: Visibility): Visibility => {
  if (x.type === 'all') return y
  if (y.type === 'all') return x
  if (x.type === 'include') return { type: 'include', identities: x.identities.filter((i) => sees(y, i)) }
  if (y.type === 'include') return { type: 'include', identities: y.identities.filter((i) => sees(x, i)) }
  return { type: 'exclude', identities: tidy([...x.identities, ...y.identities]) }
}
const same = (x: Visibility, y: Visibility) => JSON.stringify(x) === JSON.stringify(y)
type Parent = { key: string; gen: number }

/**
 * A row. `gens` is its generation, followed by the generations of inserts
 * coalesced into it: a change that names any of them is a change to this row.
 * `arrival`, `part`, `parent` and `kept` are its place, and never change.
 * `kept` is the actor's alone; a device never sees it.
 */
export type Row = { gens: number[]; a: Versioned; b: Versioned; n: number; s: number[]; m: Entries; doc: number[]; arrival: number; partition?: string; parent?: Parent; visibility: Visibility; restarted: ColumnGenerations; edited: EditTimes; wrote: Wrote }
/**
 * The versions at which each column that is no value was last written, and at which each generation after the first
 * was coalesced into the row. A value has its version beside it. The actor's alone: it is what catch-up reads.
 */
export type Wrote = { columns: Partial<Record<Exclude<Column, Col>, number>>; gens: number[] }
/** When the value each column holds was written, by its writer's clock. The actor's alone, and only of columns resolved by it. */
export type EditTimes = Partial<Record<Col, number>>
/**
 * The generation of each column the server has restarted: the actor's version
 * when it did. A column never restarted has none. A device is sent them with
 * the row, and a write to a column names the one it was made on.
 */
/** What a map holds: here its keys hold numbers. */
export type Entries = Record<string, number>
export type ColumnGenerations = Partial<Record<Column, number>>
export type Rows = Map<string, Row>
export type Db = Record<Table, Rows>

/**
 * One write of the app's, as a trigger records it. `bad` stands for a change the app's check will refuse.
 * `made` is not sent: it tells two operations apart that were given one seq, for the checks.
 * `at` is when it was made, by the device's clock. `knew` is not sent: it is for the checks, the device's cursor then, where it held the row as confirmed.
 */
export type Op = { seq: number; table: Table; key: string; gen: number; bad?: boolean; made?: number; /** The transaction of the app's it was made in, where that is applied all or none: the seq of its first operation. */ atomic?: number } & (
  | { kind: 'insert'; a: number; b: Value; n: number; s?: number[]; m?: Entries; doc: number[]; at: number; after?: number; seen: number; partition?: string; parent?: Parent; exclude: number[]; include?: number[] }
  /** `on`, here and below, is the generation of the column the write was made on: none, where the device knew of none. */
  | { kind: 'set'; col: Col; value: Value; at: number; knew?: number; base: number; on?: number }
  | { kind: 'add'; amount: number; on?: number }
  /** What a write of a set did to it: the elements it put in, and those it took out. */
  | { kind: 'elements'; added: number[]; removed: number[]; on?: number }
  /** What a write of a map did to it: the keys it set, each with what it now holds, and those it removed. */
  | { kind: 'entries'; set: Entries; removed: string[]; on?: number }
  /** What the app's document holds that the confirmed one does not. In a device's outbox it is empty: it is worked out when it is sent. */
  | { kind: 'merge'; payload: number[]; on?: number }
  /** The server's alone: the column holds this value, and a new generation of it begins. A set or a document holds the value alone. */
  | { kind: 'restart'; col: Column; value: Value }
  | { kind: 'delete' }
)

const columns: Column[] = ['a', 'b', 'n', 's', 'm', 'doc']

/** The column an operation writes, where it writes one. */
export const columnOf = (op: Op): Column | undefined =>
  op.kind === 'set' ? op.col : op.kind === 'add' ? 'n' : op.kind === 'elements' ? 's' : op.kind === 'entries' ? 'm' : op.kind === 'merge' ? 'doc' : undefined

/** A set after a write of it: the elements put in are in, and those taken out are out, whatever else it holds. */
export const elements = (held: number[], added: number[], removed: number[]) => merge(held, added).filter((x) => !removed.includes(x))
/** A map after a write of it: the keys set hold what they were set to, and those removed are out, whatever else it holds. Its keys are in order. */
export const entries = (held: Entries, set: Entries, removed: string[]): Entries =>
  Object.fromEntries(Object.entries({ ...held, ...set }).filter(([k]) => !removed.includes(k)).sort(([x], [y]) => (x < y ? -1 : 1)))
const alike = (x: Entries, y: Entries) => JSON.stringify(x) === JSON.stringify(y)

/** Merging two documents. */
export const merge = (held: number[], arriving: number[]) => [...new Set([...held, ...arriving])].sort((x, y) => x - y)

/** What the actor sends of a change it applied. */
export type Change = { table: Table; key: string; gen: number } & (
  | { kind: 'insert'; row: Row }
  /** `doc` is a payload to merge in: what the actor was sent, sent on as it came. */
  /** `restarted` names a column that begins a generation with this change: what it carries for the column is put in place of what was held, a document too. */
  | { kind: 'update'; a?: Versioned; b?: Versioned; n?: number; s?: number[]; m?: Entries; doc?: number[]; coalesced?: number; restarted?: { col: Column; gen: number } }
  | { kind: 'delete' }
)

/** `reset`: the write was made on a generation of its column that the server has since ended. */
export type ChangeResult = 'applied' | 'rejected' | 'gone' | 'reset'
type Judged = { result: ChangeResult; change?: Change }

/**
 * One life of a row that was deleted: kept though the key is used again, since a device that was away may hold that
 * life still. `arrival` and `visibility` say who was sent it.
 */
type Tombstone = { gens: number[]; arrival: number; version: number; visibility: Visibility }
/** By key, the lives deleted, oldest first. */
export type Tombstones = Record<Table, Map<string, Tombstone[]>>

/** What only the actor has. `identity` is null for a write of the app's on the server. */
/** `own`: the versions the sender's batches before this one took, which it was confirmed. */
type Authority = { now: number; ver: number; start: number; own: Own; identity: number | null; tombstones: Tombstones; rules: Rules }

let nextGen = 1
/** Stands for 8 random bytes: never the same twice. */
export const newGeneration = () => nextGen++

export const emptyDb = (): Db => ({ t: new Map(), m: new Map(), c: new Map() })
/** A row as it is sent: its visibility, the times of its edits and when it was written are the actor's alone. */
const wire = (r: Row): Row => ({ ...structuredClone(r), visibility: everyone, edited: {}, wrote: { columns: {}, gens: [] } })
export const show = (rows: Rows) =>
  JSON.stringify([...rows].sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, r]) => [k, r.gens, r.a, r.b, r.n, r.s, r.m, r.doc, r.arrival, r.partition ?? null, r.parent?.key ?? null, columns.map((c) => r.restarted[c] ?? 0)]))

/** The times of a row's edits where it is made, for the columns resolved by them. */
const editedAt = (actor: Authority, at: number): EditTimes =>
  Object.fromEntries((['a', 'b'] as const).filter((c) => actor.rules[c] === 'latestEdit').map((c) => [c, Math.min(at, actor.now)]))

/**
 * Rule 2: how one change is applied.
 *
 * The actor calls it with its authority, and the change is applied for
 * good. A device calls it without, over a copy of its confirmed rows, to
 * work out what the app sees.
 */
export function apply(db: Db, op: Op, actor?: Authority): Judged {
  const rows = db[op.table]
  const row = rows.get(op.key)
  const at = { table: op.table, key: op.key }
  // A row the sender is not sent is, for the sender, a row that is not there.
  const hidden = (r: { visibility: Visibility }) => !!actor && actor.identity !== null && !sees(r.visibility, actor.identity)
  /** A value written to a column: refused, taken, or resolved to what the column holds already. */
  const write = (r: Row, col: Col, value: Value, base: number, at: number): 'rejected' | 'changed' | 'same' => {
    // A device shows what its app wrote: the resolution is the actor's alone.
    if (!actor) {
      r[col] = { value, ver: r[col].ver }
      return 'changed'
    }
    const rule = actor.rules[col]
    const server = actor.identity === null
    // Changed after what the device had seen, and not by this batch or one before it that the device was confirmed. An insert knows of no row.
    const { ver } = r[col]
    const conflict = ver > base && !(ver > actor.start) && !(op.kind === 'set' && actor.own.some((o) => ver > o.after && ver <= o.version))
    const heldAt = r.edited[col]
    if (rule === 'latestEdit') {
      // A clock that runs fast says no more than that the edit was made now.
      const edited = Math.min(at, actor.now)
      // A value with no time was written under another resolution: what arrives stands.
      if (!server && conflict && heldAt !== undefined && edited < heldAt) return value === r[col].value ? 'same' : 'rejected'
      // An edit made having seen another is later than it, whatever the clock says.
      const next = Math.max(edited, heldAt ?? edited)
      if (value === r[col].value && next === heldAt) return 'same'
      r.edited[col] = next
      r[col] = { value, ver: actor.ver }
      return 'changed'
    }
    // A write of the app's on the server is not resolved: it sets the value.
    const next = server ? value : resolutions[rule]({ current: r[col].value, incoming: value, conflict })
    if (next === refused) return 'rejected'
    if (next === r[col].value) return 'same'
    delete r.edited[col]
    r[col] = { value: next, ver: actor.ver }
    return 'changed'
  }
  if (op.kind === 'insert') {
    let parent: Row | undefined
    if (op.parent) {
      parent = db.m.get(op.parent.key)
      if (!parent || hidden(parent) || !parent.gens.includes(op.parent.gen)) return { result: 'gone' }
    }
    // What the check said, and with the parent's what the row would have. A writer is always sent its own row: a check that says otherwise is refused, not mended.
    const said = visibilityOf(op)
    const wanted = parent ? both(said, parent.visibility) : said
    const unseen = !!actor && actor.identity !== null && !sees(said, actor.identity)
    if (row) {
      if (hidden(row)) return { result: 'gone' }
      // Two devices made the same row: this insert is coalesced into it. A row's placement does not change.
      if (row.partition !== op.partition || row.parent?.key !== op.parent?.key) return { result: 'rejected' }
      if (actor && op.bad) return { result: 'rejected' }
      // Two inserts are one row only where they are sent to the same identities. The sender sees the row, so the refusal tells it nothing, and a check that left the sender out differs from a row the sender sees.
      if (actor && !same(wanted, row.visibility)) return { result: 'rejected' }
      const coalesced = row.gens.includes(op.gen) ? undefined : op.gen
      if (coalesced !== undefined) row.gens.push(coalesced)
      const change: Extract<Change, { kind: 'update' }> = { ...at, gen: row.gens[0]!, kind: 'update', coalesced }
      // The insert was made knowing of no row, so of no generation of a column: it does not reach a column the server has restarted.
      const fresh = (col: Column) => row.restarted[col] === undefined
      if (fresh('a') && write(row, 'a', op.a, 0, op.at) === 'changed') change.a = { ...row.a }
      if (fresh('b') && write(row, 'b', op.b, 0, op.at) === 'changed') change.b = { ...row.b }
      if (fresh('n') && op.n !== 0) change.n = row.n += op.n
      const held = fresh('s') ? merge(row.s, op.s ?? []) : row.s
      if (held.length > row.s.length) change.s = row.s = held
      const mapped = fresh('m') ? entries(row.m, op.m ?? {}, []) : row.m
      if (!alike(mapped, row.m)) change.m = row.m = mapped
      const merged = fresh('doc') ? merge(row.doc, op.doc) : row.doc
      if (merged.length > row.doc.length) change.doc = [...op.doc]
      row.doc = merged
      // Neither a value nor a generation changed: the insert is applied, and there is nothing to send.
      const changed = coalesced !== undefined || change.a || change.b || change.n !== undefined || change.s || change.m || change.doc
      return changed ? { result: 'applied', change } : { result: 'applied' }
    }
    if (actor) {
      const d = actor.tombstones[op.table].get(op.key)?.at(-1)
      // Made without knowing of the delete.
      if (d && !(op.after !== undefined && d.gens.includes(op.after)) && op.seen < d.version) return { result: 'gone' }
      if (op.bad || unseen) return { result: 'rejected' }
    }
    const ver = actor ? actor.ver : 0
    const visibility = actor ? wanted : everyone
    const made: Row = { gens: [op.gen], a: { value: op.a, ver }, b: { value: op.b, ver }, n: op.n, s: merge([], op.s ?? []), m: entries({}, op.m ?? {}, []), doc: merge([], op.doc), arrival: ver, partition: op.partition, parent: op.parent && { ...op.parent }, visibility, restarted: {}, edited: actor ? editedAt(actor, op.at) : {}, wrote: { columns: {}, gens: [] } }
    rows.set(op.key, made)
    return { result: 'applied', change: { ...at, gen: op.gen, kind: 'insert', row: wire(made) } }
  }
  // An update or a delete touches the generation it names and no other.
  if (!row || hidden(row) || !row.gens.includes(op.gen)) return { result: 'gone' }
  const gen = row.gens[0]!
  // A write reaches the generation of the column it was made on, and no other: one made before the column was restarted is taken out, before the app's check is asked.
  const col = columnOf(op)
  if (col && row.restarted[col] !== ('on' in op ? op.on : undefined)) return { result: 'reset' }
  if (actor && op.bad) {
    // The check is asked of what would change: a write that comes to nothing is answered without it.
    if (op.kind === 'delete' || op.kind === 'restart') return { result: 'rejected' }
    const tried = apply({ ...db, [op.table]: new Map([[op.key, structuredClone(row)]]) }, { ...op, bad: false }, actor)
    return tried.change ? { result: 'rejected' } : tried
  }
  if (op.kind === 'restart') {
    if (!actor) return { result: 'applied' }
    row.restarted[op.col] = actor.ver
    const change: Extract<Change, { kind: 'update' }> = { ...at, gen, kind: 'update', restarted: { col: op.col, gen: actor.ver } }
    // Its time is left as it is: a write made before the column was restarted does not reach the column, and one made after knows of it.
    if (op.col === 'a' || op.col === 'b') change[op.col] = row[op.col] = { value: op.value, ver: actor.ver }
    else if (op.col === 'n') change.n = row.n = op.value!
    else if (op.col === 'm') change.m = row.m = { x: op.value! }
    else change[op.col] = row[op.col] = [op.value!]
    return { result: 'applied', change: structuredClone(change) }
  }
  if (op.kind === 'set') {
    const wrote = write(row, op.col, op.value, op.base, op.at)
    if (wrote === 'rejected') return { result: 'rejected' }
    // Applied means the write was resolved, not that the value changed.
    if (wrote === 'same') return { result: 'applied' }
    return { result: 'applied', change: { ...at, gen, kind: 'update', [op.col]: { ...row[op.col] } } }
  }
  if (op.kind === 'add') {
    if (op.amount === 0) return { result: 'applied' }
    row.n += op.amount
    return { result: 'applied', change: { ...at, gen, kind: 'update', n: row.n } }
  }
  if (op.kind === 'elements') {
    // Nothing is in conflict with it either: each element is put in or taken out, in the order the writes arrive.
    const held = elements(row.s, op.added, op.removed)
    if (held.length === row.s.length && held.every((x) => row.s.includes(x))) return { result: 'applied' }
    row.s = held
    return { result: 'applied', change: { ...at, gen, kind: 'update', s: [...held] } }
  }
  if (op.kind === 'entries') {
    // Nor with a map: each key is set or removed, in the order the writes arrive.
    const held = entries(row.m, op.set, op.removed)
    if (alike(held, row.m)) return { result: 'applied' }
    row.m = held
    return { result: 'applied', change: { ...at, gen, kind: 'update', m: { ...held } } }
  }
  if (op.kind === 'merge') {
    // Nothing is in conflict with a merge: it is never judged against a base.
    const merged = merge(row.doc, op.payload)
    if (merged.length === row.doc.length) return { result: 'applied' }
    row.doc = merged
    return { result: 'applied', change: { ...at, gen, kind: 'update', doc: [...op.payload] } }
  }
  rows.delete(op.key)
  // The rows that follow it follow it.
  if (op.table === 'm') for (const [k, c] of db.c) if (c.parent!.key === op.key) db.c.delete(k)
  if (actor) {
    const lives = actor.tombstones[op.table]
    lives.set(op.key, [...(lives.get(op.key) ?? []), { gens: row.gens, arrival: row.arrival, version: actor.ver, visibility: row.visibility }])
  }
  return { result: 'applied', change: { ...at, gen, kind: 'delete' } }
}

// -------------------------------------------------------------- messages

/** `identity` stands for what the app says of the request: who it is, and as which member. `syncedIdentity` is the one the device took its rows under. */
/**
 * A sync contract, as far as the model needs one: two of one family differ
 * only by what the higher level adds, and two of different families read
 * the same operation differently.
 */
export type Contract = { family: number; level: number }
/** Whether what was recorded under `older` says the same under `newer`. */
export const additive = (older: Contract, newer: Contract) => older.family === newer.family && older.level <= newer.level

export type Hello = { type: 'hello'; contract: Contract; client: number; identity: number; syncedIdentity: number; actor: number | null; cursor: number | null }
export type Own = { after: number; version: number }[]
export type Push = { type: 'push'; batch: number; ops: Op[]; own: Own }
/** A page of a partition at some version: the rows that arrived at it or before, or those that arrived after. */
export type Place = { before: number } | { after: number }
/** Rows of m the device does not hold: the newest of a partition, a page at some place in it, or some by their keys. */
export type Ask = { type: 'ask'; partition?: string; which: 'newest' | Place | { keys: string[] } }
/**
 * Something relayed and not stored: a presence, which replaces the last
 * this speaker said (null takes it away), or an event, said once. A socket
 * may speak for several speakers: the tabs that share it. `bad` and `keep`
 * stand for the answer of the app's check: refused, or not sent to these.
 */
export type Say = { type: 'say'; bad?: boolean; exclude: number[] } & ({ speaker: number; presence: number | null } | { event: number })
export type Up = Hello | Push | Ask | Say

/** A batch of a device's, and the versions it took. */
export type Batch = { number: number; after: number; version: number }
/** Arrivals after one version and up to another; `through` is null for a head, which reaches the cursor. */
export type Range = { after: number; through: number | null }

export type Down =
  | { type: 'welcome'; actor: number; fullResync: boolean; lastBatch: number }
  /** The actor does not take the device's contract. Nothing else is said on this socket. */
  | { type: 'incompatible' }
  | {
      type: 'line'
      changes: Change[]
      /** The actor's version before these. Absent when the message is the actor as it stands. */
      after?: number
      version: number
      /** The last batch of this device's that the actor has applied, as of `version`. */
      batch?: Batch
      /** The result of each operation of that batch, by its seq. */
      results?: [number, ChangeResult][]
      caughtUp: boolean
    }
  /** What a socket said, with who it speaks for: that is the actor's word. `conn` names the socket; a server's broadcast has neither. */
  | { type: 'said'; conn: number; identity: number; speaker: number; presence: number | null }
  | { type: 'said'; identity: number | null; event: number }
  | { type: 'page'; which: Ask['which']; rows: { table: Table; key: string; row: Row }[]; ranges: ({ partition: string } & Range)[]; version: number; gone: string[] }

/** `conn` and `presences` are what the actor keeps with a socket: a number for it, and the last presence of each speaker with whom it excludes. */
export type Socket = { open: boolean; welcomed: boolean; contract?: Contract; identity: number; up: Up[]; down: Down[]; lastPush?: Push; conn: number; presences: Record<number, { value: number; excluded: number[] }> }

// ---------------------------------------------------------------- actor

export type Entry = { after: number; version: number; changes: { change: Change; visibility: Visibility }[]; client?: number; batch?: number }
type Client = Batch & { results: [number, ChangeResult][] }

export type ServerWrite = { table: Table; key: string } & (
  | { kind: 'insert'; a: number; b: Value; n: number; doc: number[]; partition: string; parentKey: string; exclude: number[]; include?: number[] }
  | { kind: 'set'; col: Col; value: Value }
  | { kind: 'add'; amount: number }
  | { kind: 'merge'; payload: number[] }
  | { kind: 'restart'; col: Column; value: Value }
  | { kind: 'delete' }
)

/**
 * What the actor delivers downstream, outside itself: what a row has come to, as it is held; that a row is gone, the
 * rows that followed it with it; that it is there and too large for a record; or that a pass has told of all there was at a
 * version. A pass is once through everything, and an actor that ends tells of one more, with nothing in it.
 */
export type Rec = { pass: number; version: number } & (
  | { kind: 'row'; table: Table; key: string; row: Row }
  | { kind: 'gone'; table: Table; key: string }
  | { kind: 'large'; table: Table; key: string }
  | { kind: 'all' }
)
/** The version at which a row was last changed. */
const changedAt = (r: Row) => Math.max(r.arrival, r.a.ver, r.b.ver, ...Object.values(r.wrote.columns), ...r.wrote.gens)

let nextActorId = 2

export class Actor {
  id = 1
  version = 0
  db: Db = emptyDb()
  /** How writes to each value column are resolved. No device is told. */
  rules: Rules = { a: 'overwrite', b: 'reject' }
  /** The server's clock. */
  now = 0
  tombstones: Tombstones = { t: new Map(), m: new Map(), c: new Map() }
  /** The version up to which tombstones have expired: a device behind it may have missed a delete, and takes the actor whole. */
  expiredThrough = 0
  clients = new Map<number, Client>()
  sockets = new Map<number, Socket>()
  nextConn = 1

  /**
   * All that is kept for what is downstream: which pass through the rows this is, the version the actor was at as it began,
   * the version up to which it has told, and whether it has said that it told of everything there was.
   */
  told = { pass: 1, start: 0, through: 0, all: false }
  /** A row whose counter holds this stands for one that is larger than a record may be. */
  large: number | null = null

  // Not protocol state: what the checks are made against.
  /** What the actor held at each version. */
  history = new Map<number, Db>([[0, emptyDb()]])
  /** Which operation was applied under each seq: `Op.made`. */
  applied = new Map<string, number | undefined>()
  /** Every operation applied, and its result. */
  outcomes = new Map<string, ChangeResult>()
  twice: string[] = []
  /** The life each generation belongs to, each row's life, and changes that went astray. */
  lives = new Map<number, number>()
  born = new Map<string, number>()
  astray: string[] = []
  /**
   * Each row's visibility, by its generation, and what was sent to an identity it is not for.
   * Kept apart from it: what the check said of the row, and the generation of the row it follows,
   * so that a row is seen to leak whatever the rule that joins the two made of them.
   */
  visibilityOf = new Map<number, Visibility>()
  saidOf = new Map<number, Visibility>()
  follows = new Map<number, number>()
  leaks: string[] = []
  /**
   * The generation of each column restarted, by the life of its row, kept apart from the rows; and
   * what went wrong by it: a write made on another generation that changed the column, or one made on this that was refused.
   */
  columnGens = new Map<string, number>()
  stale: string[] = []
  /** What has been merged into each life of a row, and what of it the row no longer holds. */
  mergedInto = new Map<string, number[]>()
  lost: string[] = []
  /**
   * Of each value column of each life: the edit made last by the clocks, of those that reached it, and the version
   * at which the column last took one; kept apart from the rows. `outdated` is said where the column holds another,
   * which is wrong if every clock is right; `unheeded` where an edit made knowing of the one held did not stand, which is wrong whatever the clocks say.
   */
  lastEdits = new Map<string, { value: Value; at: number; taken: number }>()
  outdated: string[] = []
  unheeded: string[] = []

  private send(sock: Socket, m: Down) {
    if (m.type === 'said') return void sock.down.push(m)
    const gens = m.type === 'line' ? m.changes.map((c) => c.gen) : m.type === 'page' ? m.rows.map((r) => r.row.gens[0]!) : []
    for (const g of gens) {
      const p = this.follows.get(g)
      const all = [this.visibilityOf.get(g), this.saidOf.get(g), p === undefined ? undefined : this.visibilityOf.get(p)]
      if (all.some((v) => v && !sees(v, sock.identity))) this.leaks.push(`a row not for identity ${sock.identity} was sent to it`)
    }
    sock.down.push(m)
  }

  protected visible(identity: number) {
    return (r: { visibility: Visibility }) => sees(r.visibility, identity)
  }

  /** The actor's own contract: the server's build. It takes its own and those its own only adds to. */
  contract: Contract = { family: 0, level: 0 }

  /**
   * The actor starts: for the first time, after sleep, or after its storage was set back. `another` says that it was, which nothing
   * in the storage can: it is then another actor from here on, and no socket it finds is its own.
   */
  start(another = false) {
    if (!another) return
    this.id = nextActorId++
    this.told = { pass: 1, start: this.version, through: 0, all: false }
    this.sockets = new Map()
  }

  /** Everything is told again, from the first row: for a projection made new, or one that was away for longer than the stream keeps records. */
  tellAgain() {
    this.told = { pass: this.told.pass + 1, start: this.version, through: 0, all: false }
  }

  /** The last of an actor that ends: a pass with nothing in it. No word of the rows before counts after it, in whatever order it is read. */
  tellEnd(): Rec {
    return { pass: this.told.pass + 1, version: this.version, kind: 'all' }
  }

  /** What comes next for the stream, `most` rows of it, and what is kept once it is known to be stored. Until then the same is asked again, as the rows are by then. */
  deliverDownstream(most = Infinity): { records: Rec[]; told: Actor['told'] } {
    // A delete was forgotten before it was told, and no pass will say that it told of everything after it: everything, once more.
    if (this.expiredThrough > Math.max(this.told.through, this.told.start)) this.tellAgain()
    const { pass, start, through } = this.told
    const due: Rec[] = []
    for (const table of ['t', 'm', 'c'] as const) {
      for (const [key, row] of this.db[table]) due.push(row.n === this.large ? { pass, version: changedAt(row), kind: 'large', table, key } : { pass, version: changedAt(row), kind: 'row', table, key, row: structuredClone(row) })
      // Of every life, those too that began after the last telling: it is not known whether that was stored.
      for (const [key, lives] of this.tombstones[table]) for (const d of lives) due.push({ pass, version: d.version, kind: 'gone', table, key })
    }
    const records = due.filter((r) => r.version > through).sort((x, y) => x.version - y.version)
    const to = records.length > most ? records[most - 1]!.version : this.version
    records.splice(most)
    const all = this.told.all || to >= start
    if (all && !this.told.all) records.push({ pass, version: start, kind: 'all' })
    return { records, told: { pass, start, through: to, all } }
  }

  /** Connecting, then catching up. */
  hello(sock: Socket, h: Hello) {
    // The contract is kept with the socket: it is looked at again whenever the actor's own may have changed.
    sock.contract = h.contract
    // A client has one socket. An earlier one of its own is closed, whatever this hello is answered, and nothing more is read from it.
    const earlier = this.sockets.get(h.client)
    if (earlier && earlier !== sock && earlier.open) {
      earlier.open = false
      this.closed(earlier)
    }
    if (!additive(h.contract, this.contract)) return void sock.down.push({ type: 'incompatible' })
    const c = this.clients.get(h.client) ?? { number: 0, after: 0, version: 0, results: [] }
    // What the device holds was sent to someone else: rows may have excluded one of the two.
    const fullResync = h.cursor === null || h.actor !== this.id || h.cursor < this.expiredThrough || h.syncedIdentity !== h.identity
    this.clients.set(h.client, c)
    this.sockets.set(h.client, sock)
    sock.identity = h.identity
    sock.welcomed = true
    sock.conn = this.nextConn++
    sock.presences = {}
    this.send(sock, { type: 'welcome', actor: this.id, fullResync, lastBatch: c.number })
    // Who is here already, as each last said.
    for (const other of this.others(sock)) {
      for (const [speaker, p] of Object.entries(other.presences)) {
        if (!p.excluded.includes(sock.identity)) this.send(sock, { type: 'said', conn: other.conn, identity: other.identity, speaker: Number(speaker), presence: p.value })
      }
    }
    const batch = { number: c.number, after: c.after, version: c.version }
    if (fullResync) {
      // Tables held whole are sent; of the others a device asks for what it wants.
      const changes = [...this.db.t].filter(([, r]) => this.visible(h.identity)(r)).map(([key, r]): Change => ({ table: 't', key, gen: r.gens[0]!, kind: 'insert', row: wire(r) }))
      this.send(sock, { type: 'line', changes, version: this.version, batch, results: c.results, caughtUp: true })
      return
    }
    this.send(sock, { type: 'line', changes: this.changedSince(h.cursor!, h.identity), after: h.cursor!, version: this.version, batch, results: c.results, caughtUp: true })
  }

  /**
   * What an identity's rows have come to since a version: the rows say what was written since, and the tombstones what
   * was deleted. A value written and then written over, or a row made and then deleted, is not among it.
   */
  protected changedSince(cursor: number, identity: number): Change[] {
    const see = this.visible(identity)
    const deleted: Change[] = []
    const updated: Change[] = []
    const inserted: Change[] = []
    for (const table of ['t', 'm', 'c'] as const) {
      // A life that began after the cursor was never sent. One of a row that followed its parent is told by the parent's.
      for (const [key, lives] of this.tombstones[table]) {
        for (const d of lives) if (d.version > cursor && d.arrival <= cursor && see(d)) deleted.push({ table, key, gen: d.gens[0]!, kind: 'delete' })
      }
      for (const [key, r] of this.db[table]) {
        if (!see(r)) continue
        const at = { table, key, gen: r.gens[0]! }
        // A row comes after the one it follows, and after the update that says by what generations that one is known: it may name any of them.
        if (r.arrival > cursor) {
          inserted.push({ ...at, kind: 'insert', row: wire(r) })
          continue
        }
        r.wrote.gens.forEach((version, i) => {
          if (version > cursor) updated.push({ ...at, kind: 'update', coalesced: r.gens[i + 1]! })
        })
        for (const col of columns) {
          if ((col === 'a' || col === 'b' ? r[col].ver : (r.wrote.columns[col] ?? 0)) <= cursor) continue
          const gen = r.restarted[col]
          // A document is sent as it is held, not as the payloads that made it.
          updated.push({ ...at, kind: 'update', [col]: structuredClone(r[col]), ...(gen !== undefined && gen > cursor && { restarted: { col, gen } }) })
        }
      }
    }
    return [...deleted, ...updated, ...inserted]
  }

  protected message(e: Entry, to: number, sock: Socket): Down {
    const own = e.client === to
    const changes = e.changes.filter((c) => this.visible(sock.identity)(c)).map((c) => structuredClone(c.change))
    const batch = own ? { number: e.batch!, after: e.after, version: e.version } : undefined
    const results = own && this.clients.get(to)!.number === e.batch ? this.clients.get(to)!.results : undefined
    return { type: 'line', changes, after: e.after, version: e.version, batch, results, caughtUp: false }
  }

  private others(sock: Socket) {
    return [...this.sockets.values()].filter((s) => s !== sock && s.open && s.welcomed)
  }

  /** What a socket says is relayed to the others and not stored: it takes no version. */
  say(sock: Socket, m: Say) {
    // No check is asked whether a presence may be taken away.
    if (m.bad && !('presence' in m && m.presence === null)) return
    if ('event' in m) {
      for (const other of this.others(sock)) if (!m.exclude.includes(other.identity)) this.send(other, { type: 'said', identity: sock.identity, event: m.event })
      return
    }
    const was = sock.presences[m.speaker]
    if (m.presence === null) delete sock.presences[m.speaker]
    else sock.presences[m.speaker] = { value: m.presence, excluded: m.exclude }
    const at = { type: 'said' as const, conn: sock.conn, identity: sock.identity, speaker: m.speaker }
    for (const other of this.others(sock)) {
      const sees = m.presence !== null && !m.exclude.includes(other.identity)
      if (sees) this.send(other, { ...at, presence: m.presence })
      // One who was sent the last and is not sent this one is told it is gone.
      else if (was && !was.excluded.includes(other.identity)) this.send(other, { ...at, presence: null })
    }
  }

  /** The app's server says something once, to whoever is connected. */
  broadcast(event: number) {
    for (const sock of this.sockets.values()) if (sock.open && sock.welcomed) this.send(sock, { type: 'said', identity: null, event })
  }

  /** A socket closed: its presences follow it, and those who were sent them are told. */
  closed(sock: Socket) {
    for (const [speaker, p] of Object.entries(sock.presences)) {
      for (const other of this.others(sock)) {
        if (!p.excluded.includes(other.identity)) this.send(other, { type: 'said', conn: sock.conn, identity: sock.identity, speaker: Number(speaker), presence: null })
      }
    }
    sock.presences = {}
  }

  /** A batch: applied once, each operation by the one rule. */
  /** `from` is the socket the push was read from: one that is no longer the client's socket is not applied. */
  push(clientId: number, p: Push, from?: Socket) {
    if (from && (this.sockets.get(clientId) !== from || !from.open)) return
    const c = this.clients.get(clientId)!
    if (p.batch <= c.number) return
    const after = this.version
    const results: [number, ChangeResult][] = []
    const { identity } = this.sockets.get(clientId)!
    /** Of each transaction in the batch, judged as the actor stands when its first operation is reached: the operation that would not be applied. */
    const wholes = new Map<number, ReturnType<Actor['unapplied']>>()
    const changes = p.ops.flatMap((op) => {
      const id = `${clientId}:${op.seq}`
      if (this.outcomes.has(id)) this.twice.push(`operation ${id} was applied twice`)
      // The operations of one transaction of the app's are applied all or none: where one of them is not, that one says why, and the others are rejected.
      if (op.atomic !== undefined && !wholes.has(op.atomic)) wholes.set(op.atomic, this.unapplied(p.ops.filter((o) => o.atomic === op.atomic), after, identity, p.own))
      const not = op.atomic === undefined ? undefined : wholes.get(op.atomic)
      const { result, changes } = !not ? this.change(op, after, identity, p.own) : { result: not.op === op ? not.result : ('rejected' as const), changes: [] }
      this.outcomes.set(id, result)
      this.applied.set(id, op.made)
      results.push([op.seq, result])
      return changes
    })
    this.clients.set(clientId, { number: p.batch, after, version: this.version, results })
    this.record({ after, version: this.version, changes, client: clientId, batch: p.batch })
  }

  /** The first of some operations that would not be applied, were they applied now and in their order, with what would come of it. */
  private unapplied(ops: Op[], start: number, identity: number | null, own: Own) {
    const [db, tombstones] = [structuredClone(this.db), structuredClone(this.tombstones)]
    let ver = this.version
    for (const op of ops) {
      const { result, change } = apply(db, op, { now: this.now, ver: ver + 1, start, own, identity, tombstones, rules: this.rules })
      if (result !== 'applied') return { op, result }
      if (change) ver++
    }
  }

  /** A write of the app's on the server. */
  serverWrite(w: ServerWrite) {
    const row = this.db[w.table].get(w.key)
    if ((w.kind === 'insert') === !!row) return
    const at = { seq: 0, table: w.table, key: w.key, gen: row?.gens[0] ?? newGeneration() }
    // The server writes knowing what it holds: nothing is in conflict, and a tombstone may be made again.
    let op: Op
    if (w.kind === 'insert') {
      const p = w.table === 'c' ? this.db.m.get(w.parentKey) : undefined
      if (w.table === 'c' && !p) return
      op = { ...at, kind: 'insert', a: w.a, b: w.b, n: w.n, doc: w.doc, at: this.now, seen: this.version, partition: w.table === 'm' ? w.partition : undefined, parent: p && { key: w.parentKey, gen: p.gens[0]! }, exclude: w.exclude, include: w.include }
    } else if (w.kind === 'set') op = { ...at, kind: 'set', col: w.col, value: w.value, at: this.now, base: this.version, on: row!.restarted[w.col] }
    else if (w.kind === 'add') op = { ...at, kind: 'add', amount: w.amount, on: row!.restarted.n }
    else if (w.kind === 'merge') op = { ...at, kind: 'merge', payload: w.payload, on: row!.restarted.doc }
    else if (w.kind === 'restart') op = { ...at, kind: 'restart', col: w.col, value: w.value }
    else op = { ...at, kind: 'delete' }
    const after = this.version
    const { changes } = this.change(op, after, null)
    this.record({ after, version: this.version, changes })
  }

  private change(op: Op, start: number, identity: number | null, own: Own = []) {
    const id = `${op.table}/${op.key}`
    const before = this.db[op.table].get(op.key)
    const there = !!before && !(identity !== null && !sees(before.visibility, identity))
    const mine = there && this.lives.get(op.gen) === this.born.get(id)
    const visibility = before?.visibility
    const { result, change } = apply(this.db, op, { now: this.now, ver: this.version + 1, start, own, identity, tombstones: this.tombstones, rules: this.rules })
    const col = columnOf(op)
    const truly = (c: Column) => this.columnGens.get(`${id}@${this.born.get(id)}/${c}`)
    if (col && there && mine) {
      const on = 'on' in op ? op.on : undefined
      if (on !== truly(col) && change) this.stale.push(`${op.kind} of ${id} was made on another generation of ${col} and changed it`)
      // A value column may be refused by its resolution; nothing else refuses a write made on the column as it is.
      if (on === truly(col) && result === 'reset') this.stale.push(`${op.kind} of ${id} was reset on its own generation of ${col}`)
      if (on !== truly(col) && result !== 'reset') this.stale.push(`${op.kind} of ${id} was made on another generation of ${col} and was not reset`)
      if (on === truly(col) && result === 'rejected' && op.kind !== 'set' && !op.bad) this.stale.push(`${op.kind} of ${id} was refused on its own generation of ${col}`)
    }
    if (op.kind === 'insert' && before && change?.kind === 'update') {
      for (const c of columns) if (change[c] !== undefined && truly(c) !== undefined) this.stale.push(`an insert of ${id} changed ${c}, which was restarted`)
    }
    if (op.kind === 'insert' ? result === 'applied' : mine && (op.kind === 'restart' || (op.kind === 'set' && !op.bad && result !== 'reset'))) this.noteEdit(op, id, !!before, identity === null, change)
    if (!change) {
      if (result === 'gone' && mine && op.kind !== 'insert') this.astray.push(`${op.kind} of ${id} was refused on its own life`)
      return { result, changes: [] }
    }
    this.version++
    const held = this.db[op.table].get(op.key)
    if (change.kind === 'update' && held) {
      for (const c of ['n', 's', 'm', 'doc'] as const) if (change[c] !== undefined) held.wrote.columns[c] = this.version
      if (change.coalesced !== undefined) held.wrote.gens.push(this.version)
    }
    this.history.set(this.version, structuredClone(this.db))
    if (change.kind === 'insert') {
      this.born.set(id, this.version)
      this.visibilityOf.set(op.gen, this.db[op.table].get(op.key)!.visibility)
      if (op.kind === 'insert') {
        this.saidOf.set(op.gen, visibilityOf(op))
        if (op.parent) this.follows.set(op.gen, op.parent.gen)
      }
    }
    // Nothing merged into a row is lost while the row lives.
    const life = `${id}@${this.born.get(id)}`
    // A document restarted holds what the server put there, and what was merged before is no longer owed. A coalesced insert did not reach one.
    const restartedDoc = truly('doc') !== undefined
    if (op.kind === 'restart') this.columnGens.set(`${life}/${op.col}`, this.version)
    const payload = op.kind === 'insert' ? (before && restartedDoc ? [] : op.doc) : op.kind === 'merge' ? op.payload : []
    const all = op.kind === 'restart' && op.col === 'doc' ? [...this.db[op.table].get(op.key)!.doc] : merge(this.mergedInto.get(life) ?? [], payload)
    this.mergedInto.set(life, all)
    const now = this.db[op.table].get(op.key)
    if (now && all.some((x) => !now.doc.includes(x))) this.lost.push(`${id} no longer holds something merged into it`)
    if (op.kind === 'insert') this.lives.set(op.gen, this.born.get(id)!)
    else if (!mine) this.astray.push(`${op.kind} of ${id} changed a life it was not made on`)
    return { result, changes: [{ change, visibility: visibility ?? this.db[op.table].get(op.key)!.visibility }] }
  }

  /** The checks' own account of who edited last: see `lastEdits`. It looks at no time the actor kept, and at no base version. */
  private noteEdit(op: Op, id: string, met: boolean, server: boolean, change: Change | undefined) {
    const row = this.db[op.table].get(op.key)!
    const ver = change ? this.version + 1 : this.version
    const life = `${id}@${met ? this.born.get(id) : ver}`
    for (const col of ['a', 'b'] as const) {
      if (this.rules[col] !== 'latestEdit') continue
      if (op.kind === 'insert' ? met && row.restarted[col] !== undefined : (op.kind !== 'set' && op.kind !== 'restart') || op.col !== col) continue
      const value = op.kind === 'insert' ? op[col] : 'value' in op ? op.value : 0
      const at = op.kind === 'insert' || op.kind === 'set' ? op.at : this.now
      const held = this.lastEdits.get(`${life}/${col}`)
      const knew = 'knew' in op && op.knew !== undefined && held !== undefined && op.knew >= held.taken
      const last = !held || op.kind === 'restart' || at >= held.at ? { value, at } : held
      this.lastEdits.set(`${life}/${col}`, { ...last, taken: row[col].value === value ? ver : held!.taken })
      if (row[col].value !== this.lastEdits.get(`${life}/${col}`)!.value) this.outdated.push(`${id}.${col} holds ${row[col].value}, and the last edit of it was ${this.lastEdits.get(`${life}/${col}`)!.value}`)
      if ((knew || server) && row[col].value !== value) this.unheeded.push(`${id}.${col} was written ${value} knowing of what it held, and holds ${row[col].value}`)
      if ((row.edited[col] ?? 0) > this.now) this.unheeded.push(`${id}.${col} was edited in the future`)
    }
  }

  /** One transaction: a message down every line. */
  protected record(e: Entry) {
    // A device is told what the rows have come to: of one made here and gone by the end, nothing.
    const life = (c: Change) => `${c.table}/${c.key}/${c.gen}`
    const made = new Set(e.changes.flatMap(({ change: c }) => (c.kind === 'insert' ? [life(c)] : [])))
    const told = { ...e, changes: e.changes.filter(({ change: c }) => !made.has(life(c)) || this.db[c.table].get(c.key)?.gens.includes(c.gen)) }
    for (const [client, sock] of this.sockets) {
      if (!sock.open || !sock.welcomed) continue
      // A batch that changed nothing is still told to the device that sent it.
      if (e.version > e.after || e.client === client) this.send(sock, this.message(told, client, sock))
    }
  }

  /** Rows of m a device asked for, with the rows that follow them, and the ranges they are all of. */
  ask(sock: Socket, q: Ask) {
    if (!sock.open) return
    const see = this.visible(sock.identity)
    const all = [...this.db.m].sort(([, x], [, y]) => y.arrival - x.arrival)
    let found: [string, Row][]
    let gone: string[] = []
    const ranges: ({ partition: string } & Range)[] = []
    if (typeof q.which === 'object' && 'keys' in q.which) {
      const { keys } = q.which
      found = all.filter(([k, r]) => keys.includes(k) && see(r))
      gone = keys.filter((k) => !found.some(([f]) => f === k))
      for (const [, r] of found) ranges.push({ partition: r.partition!, after: r.arrival - 1, through: r.arrival })
    } else if (typeof q.which === 'object' && 'after' in q.which) {
      const from = Math.min(q.which.after, this.version)
      const newer = all.filter(([, r]) => r.partition === q.partition && r.arrival > from).reverse()
      found = newer.slice(0, PAGE).filter(([, r]) => see(r))
      // With none left it reaches the present, and is the head.
      ranges.push({ partition: q.partition!, after: from, through: newer[PAGE] ? newer[PAGE]![1].arrival - 1 : null })
    } else {
      const upTo = q.which === 'newest' || q.which.before >= this.version ? this.version : q.which.before
      const older = all.filter(([, r]) => r.partition === q.partition && r.arrival <= upTo)
      // A page is the next rows of the partition, and of those the ones this identity is sent: what the actor reads is bounded, and a page may be empty.
      found = older.slice(0, PAGE).filter(([, r]) => see(r))
      ranges.push({ partition: q.partition!, after: older[PAGE]?.[1].arrival ?? 0, through: upTo === this.version ? null : upTo })
    }
    const rows = found.flatMap(([key, r]) => [
      { table: 'm' as const, key, row: wire(r) },
      ...[...this.db.c].filter(([, c]) => c.parent!.key === key && see(c)).map(([k, c]) => ({ table: 'c' as const, key: k, row: wire(c) })),
    ])
    this.send(sock, { type: 'page', which: q.which, rows, ranges, version: this.version, gone })
  }

  /** Tombstone expiry. */
  expire() {
    for (const d of Object.values(this.tombstones)) d.clear()
    this.expiredThrough = this.version
  }
}

// --------------------------------------------------------------- device

/**
 * What an app is told of an operation: the actor's result; `removed`, where
 * no result will come and it may have been applied; or `reset`, where it was
 * taken out of the outbox without ever being sent.
 */
export type OperationOutcome = ChangeResult | 'removed' | 'reset'

export class Device {
  id: number
  /** Who the app says this database is, and who it was when it took what it holds. */
  identity: number
  syncedIdentity: number
  actorId: number | null = null
  cursor: number | null = null
  /** The greatest version this device has had from the actor. */
  seen = 0
  /** Rule 1: what the actor has confirmed... */
  confirmed: Db = emptyDb()
  /** ...and what the app has changed since, in order. */
  outbox: Op[] = []
  /** The versions this device's batches took, each with the last operation there was as it was confirmed: what waits of those up to it was made knowing of what the batch wrote. */
  own: (Own[number] & { through: number })[] = []
  sent: number | null = null
  /** The number of the last batch sent, whatever came of it. The actor can have applied none later from this database. */
  lastBatch = 0
  /** The actor has applied a later one: the database was set back, or another has its client id. It syncs nothing until the app goes on as a new client. */
  unconfirmed = false
  lastSeq = 0
  /** Partitions of m the app wants, and the ranges held of each. */
  wanted = new Set<string>()
  ranges = new Map<string, Range[]>()
  /** What the app asked for beyond that, until it comes: pages at some place, by partition; and rows by their keys. */
  pages = new Map<string, Place[]>()
  fetching = new Set<string>()
  caughtUp = false
  pushedHere = false
  /** What was asked on this socket and not answered: of each partition one thing at a time. */
  askedHere = new Set<string>()
  /** What the app has been told became of its operations. */
  told: [number, OperationOutcome][] = []
  /** Operations a reset took out of the outbox, handed to the app to make again or not. */
  discarded: Op[] = []
  /** The contract of the app's build, and whether the actor said on this socket that it does not take it. */
  contract: Contract = { family: 0, level: 0 }
  incompatible = false
  /** The app's own document of each row the outbox merges into, by table, key and generation, as it last wrote it or was shown it. */
  wrote = new Map<string, number[]>()
  /** Not excluded in the database: what this device says of itself, by speaker; what it last heard of the others; and events heard. */
  mine: Record<number, { value: number; exclude: number[]; bad?: boolean }> = {}
  others: Record<string, { identity: number; value: number }> = {}
  heard: { identity: number | null; event: number }[] = []
  welcomed = false
  /** The actor that welcomed this socket. The device holds the rows of `actorId` until this one's have come. */
  welcomedBy: number | null = null
  /** The device's clock, which may be wrong. */
  now = 0

  constructor(id: number, identity: number) {
    this.id = id
    this.identity = this.syncedIdentity = identity
  }

  /** What the app sees: the confirmed rows with the outbox applied on top. */
  visible(): Db {
    const db = structuredClone(this.confirmed)
    // The app's table holds the app's document, whole. An operation that was sent says what it carried then, and the app sees all the same what was merged in since.
    for (const op of this.logged()) apply(db, op.kind === 'merge' ? { ...op, payload: merge(op.payload, this.wrote.get(docOf(op)) ?? []) } : op)
    return db
  }

  /**
   * The outbox as it would be sent now. A merge says what the app's document
   * holds and the confirmed one does not: the trigger recorded only that
   * the document was written, and one document cannot be told apart into
   * what each write added.
   */
  logged(): Op[] {
    return this.outbox.map((op) => {
      if (op.kind !== 'merge' || (this.sent !== null && op.seq <= this.sent)) return op
      const row = this.confirmed[op.table].get(op.key)
      const held = row?.gens.includes(op.gen) ? row.doc : []
      return { ...op, payload: (this.wrote.get(docOf(op)) ?? []).filter((x) => !held.includes(x)) }
    })
  }

  holds(partition: string, arrival: number) {
    return (this.ranges.get(partition) ?? []).some((r) => arrival > r.after && (r.through === null || arrival <= r.through))
  }

  head(partition: string) {
    return this.ranges.get(partition)?.find((r) => r.through === null)
  }

  // ---- the app's writes, as the triggers record them ----

  private next() {
    return ++this.lastSeq
  }

  /** One transaction of the app's whose writes are applied all or none: the operations it makes are marked with the seq of the first. */
  atomic(body: () => void) {
    const from = this.lastSeq
    body()
    for (const op of this.outbox) if (op.seq > from) op.atomic = from + 1
  }

  insert(table: Table, key: string, v: { a: number; b: Value; n: number; doc: number[]; partition: string; parentKey: string; exclude: number[]; include?: number[]; bad?: boolean }) {
    const db = this.visible()
    if (db[table].has(key)) return
    const p = table === 'c' ? db.m.get(v.parentKey) : undefined
    if (table === 'c' && !p) return
    const lastDelete = this.outbox.findLast((o) => o.table === table && o.key === key && o.kind === 'delete')
    this.outbox.push({
      seq: this.next(), table, key, gen: newGeneration(), bad: v.bad, kind: 'insert', a: v.a, b: v.b, n: v.n, doc: v.doc, at: this.now,
      after: lastDelete?.gen, seen: this.seen, partition: table === 'm' ? v.partition : undefined, parent: p && { key: v.parentKey, gen: p.gens[0]! },
      exclude: v.exclude, include: v.include,
    })
  }

  set(table: Table, key: string, col: Col, value: Value, bad?: boolean) {
    const row = this.visible()[table].get(key)
    // A write that leaves the value as it was is not an edit: a library may write the whole row for one column.
    if (!row || row[col].value === value) return
    // The edit is made on what the app sees, and that is what it is judged against.
    this.outbox.push({ seq: this.next(), table, key, gen: row.gens[0]!, bad, kind: 'set', col, value, at: this.now, knew: this.confirmed[table].get(key)?.gens.includes(row.gens[0]!) ? (this.cursor ?? undefined) : undefined, base: row[col].ver, on: row.restarted[col] })
  }

  add(table: Table, key: string, amount: number, bad?: boolean) {
    const row = this.visible()[table].get(key)
    if (row) this.outbox.push({ seq: this.next(), table, key, gen: row.gens[0]!, bad, kind: 'add', amount, on: row.restarted.n })
  }

  /** The app wrote a set whole. The trigger records what that write put in and took out, from the value before it. */
  elements(table: Table, key: string, value: number[], bad?: boolean) {
    const row = this.visible()[table].get(key)
    if (!row) return
    const added = value.filter((x) => !row.s.includes(x))
    const removed = row.s.filter((x) => !value.includes(x))
    // A write that leaves the set as it was is no operation, as with a value.
    if (added.length + removed.length === 0) return
    this.outbox.push({ seq: this.next(), table, key, gen: row.gens[0]!, bad, kind: 'elements', added, removed, on: row.restarted.s })
  }

  /** The app wrote a map whole. The trigger records the keys that write set and removed, from the value before it. */
  entries(table: Table, key: string, value: Entries, bad?: boolean) {
    const row = this.visible()[table].get(key)
    if (!row) return
    const set = Object.fromEntries(Object.entries(value).filter(([k, v]) => row.m[k] !== v))
    const removed = Object.keys(row.m).filter((k) => !(k in value))
    // A write that leaves the map as it was is no operation, as with a value.
    if (Object.keys(set).length + removed.length === 0) return
    this.outbox.push({ seq: this.next(), table, key, gen: row.gens[0]!, bad, kind: 'entries', set, removed, on: row.restarted.m })
  }

  /**
   * The app wrote its document. The trigger records only that it did; what
   * is sent is worked out when it is sent: what the app's document holds and
   * the confirmed one does not. So one operation says it of every write until
   * it is sent, and a write while such a one waits is not recorded again.
   */
  merge(table: Table, key: string, payload: number[], bad?: boolean) {
    const row = this.visible()[table].get(key)
    if (!row) return
    const gen = row.gens[0]!
    // The app's document is of one generation of the column: when the column is restarted the app begins another from what arrives.
    const id = docOf({ table, key, gen, on: row.restarted.doc })
    // The app writes the whole of what it sees, with what it added.
    this.wrote.set(id, merge(merge(this.wrote.get(id) ?? [], row.doc), payload))
    const waits = this.outbox.find((o) => o.kind === 'merge' && docOf(o) === id && (this.sent === null || o.seq > this.sent))
    if (waits) waits.bad ||= bad
    else this.outbox.push({ seq: this.next(), table, key, gen, bad, kind: 'merge', payload: [], on: row.restarted.doc })
  }

  delete(table: Table, key: string, bad?: boolean) {
    const row = this.visible()[table].get(key)
    if (row) this.outbox.push({ seq: this.next(), table, key, gen: row.gens[0]!, bad, kind: 'delete' })
  }

  // ---- what the device holds of m ----

  private drop(partition: string) {
    for (const [k, r] of this.confirmed.m) {
      if (r.partition !== partition || this.holds(partition, r.arrival)) continue
      this.confirmed.m.delete(k)
      for (const [ck, c] of this.confirmed.c) if (c.parent!.key === k) this.confirmed.c.delete(ck)
    }
  }

  want(partition: string) {
    this.wanted.add(partition)
  }

  /** Let go of a partition. Nothing is said to the actor. */
  unwant(partition: string) {
    this.wanted.delete(partition)
    this.ranges.delete(partition)
    this.pages.delete(partition)
    this.drop(partition)
  }

  /** Let go of everything of a partition but its head. */
  letGo(partition: string) {
    this.ranges.set(partition, (this.ranges.get(partition) ?? []).filter((r) => r.through === null))
    this.drop(partition)
  }

  // ---- the socket ----

  /**
   * Continuity with the actor is lost: the outbox is emptied and handed to
   * the app. What was in flight may have been applied; the rest was never sent.
   */
  private reset() {
    for (const o of this.outbox) this.told.push([o.seq, this.sent !== null && o.seq <= this.sent ? 'removed' : 'reset'])
    // As they would have been sent: a merge with what the app's document holds, which is forgotten below.
    this.discarded.push(...structuredClone(this.logged()))
    this.outbox = []
    this.own = []
    this.sent = null
    this.wrote.clear()
  }

  /**
   * The app goes on as a new client. What is in the outbox may have been sent
   * by the database as it was, so none of it is sent again.
   */
  startAsNewClient(id: number) {
    for (const o of this.outbox) this.told.push([o.seq, 'removed'])
    this.discarded.push(...structuredClone(this.logged()))
    this.outbox = []
    this.own = []
    this.sent = null
    this.wrote.clear()
    this.cursor = null
    this.id = id
    this.unconfirmed = false
  }

  /** The app is another build. Where its contract only adds to the old one the outbox says the same; otherwise it cannot be read. */
  update(contract: Contract) {
    if (contract.family === this.contract.family && contract.level === this.contract.level) return
    if (!additive(this.contract, contract)) this.reset()
    // Columns the old build dropped must arrive: the actor is taken whole.
    this.cursor = null
    this.contract = contract
  }

  connect(sock: Socket) {
    this.incompatible = false
    this.caughtUp = false
    this.pushedHere = false
    this.askedHere = new Set()
    sock.up.push({ type: 'hello', contract: this.contract, client: this.id, identity: this.identity, syncedIdentity: this.syncedIdentity, actor: this.actorId, cursor: this.cursor })
  }

  disconnected() {
    this.caughtUp = false
    this.welcomed = false
    // Whoever was here is not known to be here now.
    this.others = {}
  }

  /** Say where this speaker is, or with null that it is nowhere. It is said now if connected, and again on each connection. */
  present(sock: Socket | undefined, speaker: number, value: number | null, exclude: number[], bad?: boolean) {
    if (value === null) delete this.mine[speaker]
    else this.mine[speaker] = { value, exclude, bad }
    if (sock && this.welcomed) sock.up.push({ type: 'say', speaker, presence: value, exclude, bad })
  }

  /** Say something once. Not connected, it is dropped. */
  shout(sock: Socket | undefined, event: number, exclude: number[], bad?: boolean) {
    if (sock && this.welcomed) sock.up.push({ type: 'say', event, exclude, bad })
  }

  /** Asking for what is wanted and not held, and was not asked for on this socket. */
  private ask(sock: Socket) {
    const ask = (what: string, q: Ask) => {
      if (this.askedHere.has(what)) return
      this.askedHere.add(what)
      sock.up.push(q)
    }
    for (const partition of this.wanted) {
      const head = this.head(partition)
      if (!head) ask(partition, { type: 'ask', partition, which: 'newest' })
      for (const which of this.pages.get(partition) ?? []) ask(`${partition} ${JSON.stringify(which)}`, { type: 'ask', partition, which })
    }
    if (this.fetching.size > 0) ask('keys', { type: 'ask', which: { keys: [...this.fetching] } })
  }

  /** Sending: the outbox up to its newest operation, as recorded. And asking for the partitions wanted and not held. */
  push(sock: Socket) {
    if (!this.caughtUp) return
    this.ask(sock)
    if (this.sent === null) {
      if (this.outbox.length === 0) return
      // What a document sends is fixed as it is first sent: the same batch is sent again the same. What is written after is another operation.
      const sent = new Map(this.logged().map((o) => [o.seq, o]))
      for (const op of this.outbox) if (op.kind === 'merge') op.payload = (sent.get(op.seq) as typeof op).payload
      this.sent = this.lastBatch = this.outbox[this.outbox.length - 1]!.seq
    } else if (this.pushedHere) return
    this.pushedHere = true
    sock.up.push({ type: 'push', batch: this.sent, ops: structuredClone(this.logged().filter((o) => o.seq <= this.sent!)), own: this.own.map(({ after, version }) => ({ after, version })) })
  }

  /** Want the rows before the head of a partition: not before a row held by itself, far from it. Asked now if it can be, or when it can. */
  older(sock: Socket | undefined, partition: string) {
    const head = this.head(partition)
    if (head) this.place(partition, { before: head.after })
    if (sock && this.caughtUp) this.ask(sock)
  }

  /** Want the rows on both sides of a version, and the partition with them. */
  around(sock: Socket | undefined, partition: string, at: number) {
    this.want(partition)
    this.place(partition, { before: at })
    this.place(partition, { after: at })
    if (sock && this.caughtUp) this.ask(sock)
  }

  private place(partition: string, which: Place) {
    const wanted = this.pages.get(partition) ?? []
    if (!this.reaches(partition, which) && !wanted.some((w) => JSON.stringify(w) === JSON.stringify(which))) this.pages.set(partition, [...wanted, which])
  }
  /** Whether what is held reaches on from a place, one way or the other. At the beginning there is nothing before. */
  private reaches(partition: string, which: Place) {
    if ('before' in which && which.before === 0) return true
    return (this.ranges.get(partition) ?? []).some(({ after, through }) => ('before' in which ? after < which.before && (through === null || through >= which.before) : after <= which.after && (through === null || through > which.after)))
  }

  /** Want one row by its key, where it is not held. */
  fetch(sock: Socket | undefined, key: string) {
    if (!this.confirmed.m.has(key)) this.fetching.add(key)
    if (sock && this.caughtUp) this.ask(sock)
  }

  receive(m: Down, sock?: Socket) {
    this.read(m, sock)
    this.shown()
  }

  /**
   * The app has one document of a row, and what is merged into it is in it
   * from then on: what the app is shown on top of its own writes is of its
   * document, though the row it came with is deleted.
   */
  private shown() {
    const db = this.visible()
    for (const op of this.outbox) {
      const row = op.kind === 'merge' ? db[op.table].get(op.key) : undefined
      if (op.kind === 'merge' && row?.gens.includes(op.gen) && row.restarted.doc === op.on) this.wrote.set(docOf(op), merge(this.wrote.get(docOf(op)) ?? [], row.doc))
    }
  }

  private read(m: Down, sock?: Socket) {
    if (m.type === 'said') {
      if ('event' in m) this.heard.push({ identity: m.identity, event: m.event })
      else if (m.presence === null) delete this.others[`${m.conn}:${m.speaker}`]
      else this.others[`${m.conn}:${m.speaker}`] = { identity: m.identity, value: m.presence }
      return
    }
    if (m.type === 'incompatible') return void (this.incompatible = true)
    if (m.type === 'welcome') {
      // The actor applied a batch this database never sent. Nothing is done with the welcome.
      if (m.lastBatch > this.lastBatch) return void (this.unconfirmed = true)
      this.welcomed = true
      // A presence is said again on each connection: the actor excluded it only with the socket that closed.
      for (const [speaker, p] of Object.entries(this.mine)) sock?.up.push({ type: 'say', speaker: Number(speaker), presence: p.value, exclude: p.exclude, bad: p.bad })
      this.welcomedBy = m.actor
      // A device told to fullResync has nothing to continue from. It keeps its rows until the actor's arrive.
      if (m.fullResync) this.cursor = null
      return
    }
    if (m.type === 'page') {
      if (m.version !== this.cursor) throw new Error(`a page as of ${m.version} reached a device at ${this.cursor}`)
      if (typeof m.which === 'object' && 'keys' in m.which) {
        this.askedHere.delete('keys')
        for (const key of [...m.rows.map((r) => r.key), ...m.gone]) this.fetching.delete(key)
      } else {
        const { partition } = m.ranges[0]!
        const { which } = m
        this.askedHere.delete(which === 'newest' ? partition : `${partition} ${JSON.stringify(which)}`)
        // Let go of since it was asked for.
        if (!this.wanted.has(partition)) return
      }
      for (const { table, key, row } of m.rows) this.confirmed[table].set(key, row)
      for (const { partition, ...range } of m.ranges) this.ranges.set(partition, join([...(this.ranges.get(partition) ?? []), range]))
      for (const [partition, wanted] of this.pages) this.pages.set(partition, wanted.filter((w) => !this.reaches(partition, w)))
      return
    }
    // Rule 3: one line. A socket keeps its order, so each message follows the last.
    const anew = m.after === undefined && this.actorId === this.welcomedBy && this.syncedIdentity !== this.identity
    if (m.after === undefined) {
      // Another actor than the one synced with: what was made on the rows of the old is not sent to the new, whatever was written before the new rows came.
      if (this.actorId !== null && this.welcomedBy !== this.actorId) {
        this.reset()
        this.seen = 0
        // Places are versions of the actor's, and another counts its own.
        this.pages = new Map()
      }
      this.actorId = this.welcomedBy
      // The actor as it stands: what the device held is replaced.
      this.confirmed = emptyDb()
      this.ranges = new Map()
      this.syncedIdentity = this.identity
    } else if (m.after !== this.cursor) throw new Error(`a message after ${m.after} reached a device at ${this.cursor}`)
    for (const c of m.changes) this.write(c)
    this.cursor = m.version
    this.seen = Math.max(this.seen, m.version)
    const b = m.batch
    if (b) {
      const results = new Map(m.results ?? [])
      for (const o of this.outbox) if (o.seq <= b.number) this.told.push([o.seq, results.get(o.seq) ?? 'removed'])
      this.outbox = this.outbox.filter((o) => o.seq > b.number)
      // What is left in the outbox was made on top of what that batch wrote, whether or not the rows are here. What is written from now on is made on the rows as they are.
      if (this.sent !== null && this.sent <= b.number) {
        this.own = [...this.own, { after: b.after, version: b.version, through: this.lastSeq }].filter((o) => this.outbox.some((op) => op.seq <= o.through))
        this.sent = null
      }
      // A document no operation in the outbox merges into is the confirmed one: what the app wrote there is in it, or was refused.
      for (const id of this.wrote.keys()) if (!this.outbox.some((o) => o.kind === 'merge' && docOf(o) === id)) this.wrote.delete(id)
    }
    // Let in anew, as another member than before: what was written as the one before is not sent. What the actor had applied of it was
    // told above, so none of the rest was.
    if (anew) {
      this.sent = null
      this.reset()
    }
    if (m.caughtUp) this.caughtUp = true
  }

  /** Write a change into the confirmed rows, if it is of a row the device holds. */
  private write(c: Change) {
    const rows = this.confirmed[c.table]
    const row = rows.get(c.key)
    if (c.kind === 'insert') {
      if (row) throw new Error(`an insert of ${c.table}/${c.key} reached a device that has the row`)
      if (c.table === 't' || (c.table === 'm' && this.head(c.row.partition!)) || (c.table === 'c' && this.confirmed.m.has(c.row.parent!.key))) rows.set(c.key, c.row)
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
    if (c.coalesced !== undefined) row.gens.push(c.coalesced)
    put(row, c)
  }
}

/** The document of the app's that a merge is of: one for each generation of the row, and of the column. */
const docOf = (op: { table: Table; key: string; gen: number; on?: number }) => `${op.table}/${op.key}/${op.gen}/${op.on ?? ''}`

/** An update's columns written into a row that someone holds. */
function put(row: Row, c: Extract<Change, { kind: 'update' }>) {
  if (c.restarted) row.restarted[c.restarted.col] = c.restarted.gen
  if (c.a) row.a = c.a
  if (c.b) row.b = c.b
  if (c.n !== undefined) row.n = c.n
  if (c.s) row.s = [...c.s]
  if (c.m) row.m = { ...c.m }
  // A payload is merged into what is held, never put in its place, but where the column begins again.
  if (c.doc) row.doc = c.restarted?.col === 'doc' ? [...c.doc] : merge(row.doc, c.doc)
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

// ----------------------------------------------------------- projection

/**
 * The rows of an actor, held back from what it tells a stream. Records may come in any order and more than once, and to several
 * of these at a time over one set of tables: each says for itself whether it applies, and leaves the same whatever came before.
 */
export class Projection {
  rows = new Map<string, { table: Table; key: string; row: Row; version: number; pass: number }>()
  /** The version at which each row was last said to be gone, and at which it was last said to be too large. */
  gone = new Map<string, number>()
  large = new Map<string, number>()
  /** The latest pass that told of everything, and the version up to which it did. */
  whole = { pass: 0, version: 0 }
  /** The greatest version heard of: for showing, and nothing is judged by it. */
  heard = 0

  read(r: Rec) {
    this.heard = Math.max(this.heard, r.version)
    if (r.kind === 'all') {
      if (r.pass > this.whole.pass) this.whole = { pass: r.pass, version: r.version }
      // What an earlier pass told of and this one did not is gone, whoever forgot to say so.
      for (const [id, held] of this.rows) if (held.pass < r.pass && held.version <= r.version) this.rows.delete(id)
      return
    }
    const id = `${r.table}/${r.key}`
    if (r.kind === 'gone') {
      this.gone.set(id, Math.max(this.gone.get(id) ?? 0, r.version))
      for (const [other, held] of this.rows) if (held.version < r.version && (other === id || (held.row.parent && `m/${held.row.parent.key}` === id))) this.rows.delete(other)
      return
    }
    if (r.kind === 'large') {
      // The row is there, and so are those that follow it: only what was kept of itself is out of date.
      this.large.set(id, Math.max(this.large.get(id) ?? 0, r.version))
      if ((this.rows.get(id)?.version ?? r.version) < r.version) this.rows.delete(id)
      return
    }
    if ((this.large.get(id) ?? 0) > r.version) return
    const goneSince = (other: string) => (this.gone.get(other) ?? 0) > r.version
    if (goneSince(id) || (r.row.parent && goneSince(`m/${r.row.parent.key}`))) return
    if (this.whole.pass > r.pass && this.whole.version >= r.version) return
    const held = this.rows.get(id)
    if (held && (held.version > r.version || (held.version === r.version && held.pass >= r.pass))) return
    this.rows.set(id, { table: r.table, key: r.key, row: r.row, version: r.version, pass: r.pass })
  }

  get db(): Db {
    const db = emptyDb()
    for (const { table, key, row } of this.rows.values()) db[table].set(key, row)
    return db
  }
}
