import type { Connection } from './index.ts'
import type { Row, Table } from './rows.ts'
import { first, type Sql } from './sql.ts'

/**
 * Where one stands that is being sent more than a message holds. It is sent the rows as they were at `end`, in the order of
 * their versions: what changed after `since` (null: all there is), of which it has what is at or before `through`. `asked`
 * is when it last asked, by the actor's clock: its hold on that moment lasts for a while from there. The host keeps it
 * with the connection.
 */
export type Place = { since: number | null; through: number; end: number; asked: number }

/** What a copy takes: its bytes, as SQLite keeps them. Asked of SQLite wherever it is counted, since a string's length is another number. */
const size = 'length(cast(row as blob))'

/**
 * The rows as they were, for as long as someone is being sent them: a row is copied before it is written over, where a
 * reader has still to be sent it (website/content/docs/architecture/(synchronization)/server.mdx, "What Mofu does there"). With no
 * reader nothing is copied and nothing is kept.
 */
export class Copies {
  readonly readers = new Set<Connection>()
  /** What the copies kept take. */
  bytes = 0
  private sql: Sql
  constructor(sql: Sql) {
    this.sql = sql
  }
  setUp() {
    // `version` is the one the row had, and `until` the one that took its place.
    this.sql.run('create table if not exists mofu_copies (version integer primary key, until integer not null, tab text not null, row text not null)')
    this.bytes = first(this.sql.run(`select coalesce(sum(${size}), 0) as n from mofu_copies`))!.n as number
  }
  /** In the transaction that writes over `row`, or deletes it. */
  keep(t: Table, row: Row, until: number) {
    for (const { place: p } of this.readers) {
      if (!p || row.version <= p.through || row.version > p.end || (p.since === null && !t.whole)) continue
      this.bytes += first(this.sql.run(`insert into mofu_copies values (?, ?, ?, ?) returning ${size} as n`, row.version, until, t.name, JSON.stringify(row)))!.n as number
      return
    }
  }
  /** The copies of a table's rows as they were at `end`, after a version, in the order of their versions. */
  *of(table: string, through: number, end: number): Generator<Row> {
    for (const c of this.sql.run('select row from mofu_copies where version > ? and version <= ? and until > ? and tab = ? order by version', through, end, end, table)) yield JSON.parse(c.row as string) as Row
  }
  /** Drops what every reader has passed, and what is after the last of their moments. */
  release() {
    if (this.bytes === 0) return
    const places = [...this.readers].map((c) => c.place!)
    const passed = Math.min(Number.MAX_SAFE_INTEGER, ...places.map((p) => p.through))
    for (const c of this.sql.run(`delete from mofu_copies where version <= ? or version > ? returning ${size} as n`, passed, Math.max(0, ...places.map((p) => p.end)))) this.bytes -= c.n as number
  }
  /** The version through which deletes may be forgotten: no reader is still to be told of one before it. */
  get floor(): number {
    return Math.min(Number.MAX_SAFE_INTEGER, ...[...this.readers].map(({ place: p }) => (p!.since === null ? p!.end : p!.through)))
  }
}
