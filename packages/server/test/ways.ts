import { Core, inserted, updated, type Change, type Connection, type Options } from '../src/index.ts'
import { sees, Table, type Row, type Visibility } from '../src/rows.ts'
import type { Sql } from '../src/sql.ts'
import type { Key } from '../src/messages.ts'

// Other ways to know what a device missed and to send much of it, built on the same core to be compared with it and with
// each other (`compare.ts`, and `ways.test.ts` for whether they are right). They are part of no design.
//
//   rows    the core as it is: the versions of the rows and tombstones, read as they are by now
//   still   the same, read as it was at one version: a row written over meanwhile is copied first (copy on write)
//   log     each transaction kept with its values. Much is sent as the rows, and then what that has since
//   keys    each transaction kept as the keys it wrote. It takes the place of the index on the rows' versions

type Told = { version: number; change: Change; visibility: Visibility }

// ---- still ----

class KeepingTable extends Table {
  keep: (row: Row, until: number) => void = () => {}
  next: () => number = () => 0
  override update(row: Row, written: string[]) {
    this.keep(this.get(row.key)!, row.version)
    super.update(row, written)
  }
  override delete(key: Key) {
    this.keep(this.get(key)!, this.next())
    super.delete(key)
  }
}

type Place = NonNullable<Connection['place']> & { end: number }

export class StillCore extends Core {
  constructor(options: Options) {
    super(options)
    this.tables = new Map(options.manifest.tables.map((d) => {
      const t = new KeepingTable(this.sql, d)
      t.next = () => this.version + 1
      t.keep = (row, until) => {
        if (this.reading.some((p) => p.through < row.version && row.version <= p.end)) this.sql.run('insert into mofu_kept values (?, ?, ?, ?)', row.version, t.name, until, JSON.stringify(row))
      }
      return [d.name, t]
    }))
  }
  override start(epoch: number) {
    this.sql.run('create table if not exists mofu_kept (version integer primary key, tab text not null, until integer not null, row text not null)')
    return super.start(epoch)
  }
  private reading: Place[] = []
  /** Whoever is being sent parts, and no copy that none of them needs. */
  private settle() {
    const had = this.reading.length > 0
    this.reading = [...this.connected.values()].flatMap((c) => (c.place ? [c.place as Place] : []))
    if (had || this.reading.length > 0) this.sql.run('delete from mofu_kept where version <= ?', Math.min(...this.reading.map((p) => p.through), Number.MAX_SAFE_INTEGER))
  }
  override closed(c: Connection) {
    super.closed(c)
    this.settle()
  }
  override resume(c: Connection) {
    super.resume(c)
    // Others may be about to follow, so no copy is dropped yet.
    if (c.place) this.reading.push(c.place as Place)
  }

  /** What had changed at `end` since a version, in the order of the versions, taken up again after `through`. */
  private *at(since: number | null, through: number, end: number): Iterable<Told> {
    const sources: Iterator<Told>[] = [this.gone(since, through, end), ...[...this.tables.values()].map((t) => this.then(t, since, through, end))]
    const heads = sources.map((x) => x.next())
    for (;;) {
      let least = -1
      for (const [i, h] of heads.entries()) if (!h.done && (least < 0 || h.value.version < (heads[least]!.value as Told).version)) least = i
      if (least < 0) return
      yield heads[least]!.value as Told
      heads[least] = sources[least]!.next()
    }
  }
  private *gone(since: number | null, through: number, end: number): Generator<Told> {
    if (since === null) return
    for (const d of this.sql.run('select * from mofu_tombstones where version > ? and version <= ? and arrival <= ? order by version', through, end, since)) {
      yield { version: d.version as number, visibility: JSON.parse((d.visibility as string | null) ?? 'null'), change: { table: d.tab as string, key: JSON.parse(d.key as string), gen: JSON.parse(d.gens as string)[0], kind: 'delete' } }
    }
  }
  private *then(t: Table, since: number | null, through: number, end: number): Generator<Told> {
    const told = (row: Row): Told => ({ version: row.version, change: since === null || row.arrival > since ? inserted(t, row) : updated(t, row, since), visibility: row.visibility })
    const kept = this.sql.run('select row from mofu_kept where version > ? and version <= ? and until > ? and tab = ? order by version', through, end, end, t.name)[Symbol.iterator]()
    let k = kept.next()
    for (const row of t.since(through)) {
      if (row.version > end) break
      for (; !k.done; k = kept.next()) {
        const old = JSON.parse(k.value.row as string) as Row
        if (old.version > row.version) break
        yield told(old)
      }
      yield told(row)
    }
    for (; !k.done; k = kept.next()) yield told(JSON.parse(k.value.row as string))
  }

  protected override send(to: Connection[], since: number | null, from: number, last: object = {}) {
    for (const c of to) this.one(c, since, from, (c.place as Place | null)?.end ?? this.version, last)
    this.settle()
  }
  private one(c: Connection, since: number | null, from: number, end: number, last: object): void {
    const part: string[] = []
    let bytes = 0
    let through = from
    let more = false
    for (const { version, change, visibility } of this.at(since, from, end)) {
      const json = JSON.stringify(change)
      if (bytes > 0 && bytes + json.length > this.partBytes) {
        more = true
        break
      }
      if (sees(visibility, c.identity)) part.push(json)
      bytes += json.length
      through = version
    }
    if (!more) {
      // The client's batch is named with the changes it made, or once they have been sent.
      const { results, ...batch } = this.client(c.client)
      if (batch.version <= end && c.place) last = { ...last, caughtUp: true, batch, results }
      else if (batch.version > end) last = {}
    }
    const tail = JSON.stringify({ type: 'changes', ...(since !== null && { after: since }), ...(more ? { version: through, more } : { version: end, ...last }) }).slice(1)
    const before = c.place
    c.place = more ? ({ since, through, end, expired: before?.expired ?? this.expiredThrough } as Place) : null
    c.send(`{"changes":[${part.join(',')}],${tail}`)
    // What has changed since is sent as what another difference would be: from here, to now.
    if (!more && end < this.version) {
      const { results, ...batch } = this.client(c.client)
      this.one(c, end, end, this.version, { caughtUp: true, batch, results })
    }
  }
}

// ---- log ----

class ToldTable extends Table {
  told: (t: Told & { key: Key }) => void = () => {}
  next: () => number = () => 0
  override setUp() {
    super.setUp()
    this.sql.run(`drop index "_mofu_${this.name}_version"`)
  }
  override insert(row: Row) {
    super.insert(row)
    this.told({ version: row.version, key: row.key, visibility: row.visibility, change: inserted(this, row) })
  }
  override update(row: Row, written: string[]) {
    super.update(row, written)
    this.told({ version: row.version, key: row.key, visibility: row.visibility, change: updated(this, row, row.version - 1) })
  }
  override delete(key: Key) {
    const row = this.get(key)!
    super.delete(key)
    this.told({ version: this.next(), key, visibility: row.visibility, change: { table: this.name, key, gen: row.gens[0]!, kind: 'delete' } })
  }
}

type LogPlace = { since: number | null; through: number; expired: number; table?: number; row?: number; until?: number; scanned?: number }

export class LogCore extends Core {
  protected pending: (Told & { key: Key })[] = []
  protected size = 0
  /** The entries kept, for what trimming costs: one goes for each that comes. */
  protected keep = 1_000_000
  constructor(options: Options & { keep?: number }) {
    super(options)
    if (options.keep !== undefined) this.keep = options.keep
    this.tables = new Map(options.manifest.tables.map((d) => {
      const t = new ToldTable(this.sql, d)
      t.next = () => this.version + 1
      t.told = (told) => {
        this.pending.push(told)
        this.size += this.weigh(told)
        if (this.size > this.partBytes) this.log(false)
      }
      return [d.name, t]
    }))
  }
  protected weigh(told: Told & { key: Key }) {
    return JSON.stringify(told.change).length
  }
  protected entry(told: (Told & { key: Key })[]): unknown {
    return told.map(({ version, change, visibility }) => ({ version, change, visibility }))
  }
  override start(epoch: number) {
    this.sql.run('create table if not exists mofu_log (version integer primary key, after integer not null, last integer not null, entry text not null)')
    const another = super.start(epoch)
    this.forgotten()
    return another
  }
  /** What was before the oldest entry kept can be told no more, as with a tombstone that has expired. */
  private forgotten() {
    const [oldest] = [...this.sql.run('select after from mofu_log order by version limit 1')]
    if (oldest) this.expiredThrough = Math.max(this.expiredThrough, oldest.after as number)
  }
  protected log(last: boolean) {
    if (this.pending.length === 0) return
    this.sql.run('insert into mofu_log values (?, ?, ?, ?)', this.pending.at(-1)!.version, this.pending[0]!.version - 1, +last, JSON.stringify(this.entry(this.pending)))
    this.pending = []
    this.size = 0
    this.kept++
    if (this.kept <= this.keep) return
    this.sql.run('delete from mofu_log where version = (select min(version) from mofu_log)')
    this.kept--
    this.forgotten()
  }
  private kept = 0
  override transaction(body: () => void | undefined, push?: any) {
    if (this.open) return super.transaction(body)
    this.pending = []
    this.size = 0
    super.transaction(() => {
      body()
      this.log(true)
    }, push)
  }

  protected override send(to: Connection[], since: number | null, from: number, last: object = {}) {
    for (const c of to) this.one(c, since, from, last)
  }
  private one(c: Connection, since: number | null, from: number, last: object) {
    const place = c.place as LogPlace | null
    const tell = (changes: string[], version: number, next: LogPlace | null, more: boolean, also: object = {}) => {
      c.place = next as Connection['place']
      const after = since === null ? {} : { after: since }
      c.send(`{"changes":[${changes.join(',')}],${JSON.stringify({ type: 'changes', ...after, version, ...(more && { more }), ...also }).slice(1)}`)
    }
    const { expired } = place ?? { expired: this.expiredThrough }
    // First the rows as they are, in the order of the tables, a part at a time, and what version the first was read at.
    if (since === null && place?.scanned === undefined) {
      const at = place ?? { since, through: this.version, expired, table: 0, row: 0 }
      const tables = [...this.tables.values()]
      const part: string[] = []
      let bytes = 0
      let { table = 0, row = 0 } = at
      for (; table < tables.length; table++, row = 0) {
        const t = tables[table]!
        for (const r of this.sql.run(`select rowid as _row, * from "${t.name}" where rowid > ? order by rowid`, row)) {
          const held = (t as any).read(r) as Row
          const json = JSON.stringify({ ...inserted(t, held), version: held.version })
          if (bytes > 0 && bytes + json.length > this.partBytes) return tell(part, at.through, { ...at, table, row } as LogPlace, true)
          if (sees(held.visibility, c.identity)) part.push(json)
          bytes += json.length
          row = r._row as number
        }
      }
      if (this.version === at.through) return tell(part, this.version, null, false, last)
      return tell(part, at.through, { since, through: at.through, expired, scanned: this.version }, true)
    }
    // What it is to be told next is kept no more: it begins again, with its next hello.
    if (from < this.expiredThrough) {
      this.connected.delete(c.client)
      return c.close()
    }
    // Then what was written since, change by change, taken in at the end of each part that ends a transaction.
    const part: string[] = []
    let bytes = 0
    let through = from
    let whole = from
    let count = 0
    let more = false
    for (const e of this.sql.run('select * from mofu_log where version > ? order by version', from)) {
      if (bytes > 0 && bytes + (e.entry as string).length > this.partBytes) {
        more = true
        break
      }
      for (const { version, change, visibility } of JSON.parse(e.entry as string) as Told[]) if (sees(visibility, c.identity)) part.push(JSON.stringify({ ...change, version }))
      bytes += (e.entry as string).length
      through = e.version as number
      if (e.last) (whole = through), (count = part.length)
    }
    // A part is cut where a transaction ends, if one does: the device has a moment there, and goes on from it.
    if (more && whole > from && whole < through) (through = whole), (part.length = count)
    const moment = !more || whole === through
    const taken = moment && through >= (place?.scanned ?? 0)
    if (!more) return tell(part, this.version, null, false, last)
    return tell(part, through, { since: taken ? through : since, through, expired, scanned: taken ? 0 : place?.scanned ?? 0 }, !taken, { next: true })
  }
}

// ---- keys ----

/** What catch-up reads is the same, found by a log of keys. Only for tables small enough to be sent whole at once. */
export class KeysCore extends LogCore {
  constructor(options: Options & { keep?: number }) {
    super(options)
    const sql: Sql = this.sql
    const kept = (version: number) => version >= this.expiredThrough && version > 0
    for (const t of this.tables.values()) {
      t.since = function* (version: number) {
        if (!kept(version)) {
          const all = [...sql.run(`select * from "${t.name}"`)].map((r) => (t as any).read(r) as Row)
          return yield* all.filter((r) => r.version > version).sort((a, b) => a.version - b.version)
        }
        for (const e of sql.run('select entry from mofu_log where version > ? order by version', version)) {
          for (const [v, table, key] of JSON.parse(e.entry as string) as [number, string, Key][]) {
            if (table !== t.name || v <= version) continue
            const row = t.get(key)
            if (row?.version === v) yield row
          }
        }
      }
    }
  }
  protected override weigh(told: Told & { key: Key }) {
    return JSON.stringify(told.key).length + 20
  }
  protected override entry(told: (Told & { key: Key })[]) {
    return told.map((t) => [t.version, t.change.table, t.key])
  }
  protected override send(to: Connection[], since: number | null, from: number, last: object = {}) {
    ;(Core.prototype as any).send.call(this, to, since, from, last)
  }
}

export const ways = { rows: Core, still: StillCore, log: LogCore, keys: KeysCore }
export type Way = keyof typeof ways
