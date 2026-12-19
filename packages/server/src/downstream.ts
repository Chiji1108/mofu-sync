import type { Key, Values } from '@mofu-sync/definition/messages'
import type { Row, Table, Visibility } from './rows.ts'
import { first, type Sql } from './sql.ts'

// What an actor tells of its rows to whatever follows them outside it
// (website/content/docs/architecture/(infrastructure)/downstream.mdx).

/** Which tables are told, each whole or without some columns. */
export type Telling = Record<string, true | { without: string[] }>

/**
 * One thing told: what a row has come to, with whom it is for and the keys of the rows it follows, the nearest first; that a row
 * is gone, and what followed it with it; that a row is there and does not fit a record; or that a pass has told of all there was
 * at a version. `actor` is the actor's name, `version` is its own, and `pass` says which time through its rows this is.
 */
export type Rec = { format: 1; actor: string; pass: number; version: number } & (
  | { kind: 'row'; table: string; key: Key; values: Values; visibility: Visibility; follows: Key[] }
  | { kind: 'gone'; table: string; key: Key }
  | { kind: 'large'; table: string; key: Key }
  | { kind: 'all' }
)

/** All that is kept for it: the pass, the version the actor was at as the pass began, the version told through, and whether the pass has said it told of all. */
export type Told = { pass: number; start: number; through: number; all: boolean }

const utf8 = new TextEncoder()

/** A record as the stream is given it: the bytes that are counted are the bytes that are sent. */
export const content = (rec: Rec): Uint8Array => utf8.encode(JSON.stringify(rec))

export class Downstream {
  private sql: Sql
  private tables: Table[]
  private telling: Telling
  private actor: string
  private recordBytes: number
  private callBytes: number
  told!: Told

  constructor(sql: Sql, tables: Map<string, Table>, telling: Telling, actor: string, limits: { recordBytes?: number; callBytes?: number } = {}) {
    this.sql = sql
    this.telling = telling
    this.actor = actor
    for (const name of Object.keys(telling)) if (!tables.has(name)) throw new Error(`no synced table is named "${name}"`)
    this.tables = [...tables.values()].filter((t) => telling[t.name])
    // Of K2: a record is 1,000,000 bytes at most, and a call 5,000,000.
    this.recordBytes = limits.recordBytes ?? 900_000
    this.callBytes = limits.callBytes ?? 4_000_000
  }

  /** As the actor starts, at `version`. An actor that is another than before, or tells other tables or columns, begins from its first row. */
  setUp(version: number, another: boolean) {
    this.sql.run('create table if not exists mofu_told (one integer primary key check (one = 1), pass integer not null, start integer not null, through integer not null, whole integer not null, telling text not null)')
    const was = first(this.sql.run('select * from mofu_told'))
    const telling = JSON.stringify(Object.entries(this.telling).sort(([x], [y]) => (x < y ? -1 : 1)).map(([t, of]) => [t, of === true ? [] : [...of.without].sort()]))
    this.told = was && !another ? { pass: was.pass as number, start: was.start as number, through: was.through as number, all: was.whole === 1 } : { pass: 1, start: version, through: 0, all: false }
    if (was && !another && was.telling !== telling) this.told = { pass: this.told.pass + 1, start: version, through: 0, all: false }
    this.sql.run('insert or replace into mofu_told values (1, ?, ?, ?, ?, ?)', this.told.pass, this.told.start, this.told.through, Number(this.told.all), telling)
  }
  private keep(told: Told) {
    this.told = told
    this.sql.run('update mofu_told set pass = ?, start = ?, through = ?, whole = ?', told.pass, told.start, told.through, Number(told.all))
  }

  /** Everything is told again, from the first row. */
  again(version: number) {
    this.keep({ pass: this.told.pass + 1, start: version, through: 0, all: false })
  }

  /** Whether there is something to tell. */
  due(version: number, expiredThrough: number): boolean {
    return this.told.through < version || !this.told.all || expiredThrough > Math.max(this.told.through, this.told.start)
  }

  /**
   * What comes next, as much as one call takes or `most` records, and what is kept once it is known to be stored: given to
   * `stored`. Until then the same is asked for again, as the rows are by then.
   */
  next(version: number, expiredThrough: number, most = Infinity): { records: Rec[]; contents: Uint8Array[]; told: Told } {
    // A delete was forgotten before it was told, and no pass will say that it told of everything after it: everything, once more.
    if (expiredThrough > Math.max(this.told.through, this.told.start)) this.again(version)
    const { pass, start, through } = this.told
    const records: Rec[] = []
    const contents: Uint8Array[] = []
    let bytes = 0
    let to = version
    for (const rec of this.since(through, pass)) {
      const whole = content(rec)
      const told: Rec = whole.length > this.recordBytes && rec.kind === 'row' ? { format: 1, actor: this.actor, pass, version: rec.version, kind: 'large', table: rec.table, key: rec.key } : rec
      const bytesOf = told === rec ? whole : content(told)
      if (records.length >= most || (records.length > 0 && bytes + bytesOf.length > this.callBytes)) {
        to = records.at(-1)!.version
        break
      }
      records.push(told)
      contents.push(bytesOf)
      bytes += bytesOf.length
    }
    const all = this.told.all || to >= start
    if (all && !this.told.all) {
      records.push({ format: 1, actor: this.actor, pass, version: start, kind: 'all' })
      contents.push(content(records.at(-1)!))
    }
    return { records, contents, told: { pass, start, through: to, all } }
  }
  /** What `next` gave is stored. Where everything is being told again since, it says nothing of that. */
  stored(told: Told) {
    if (told.pass === this.told.pass) this.keep(told)
  }

  /** The rows and the deletes after a version, in the order of their versions. */
  private *since(through: number, pass: number): Generator<Rec> {
    const from = [this.deleted(through, pass), ...this.tables.map((t) => this.written(t, through, pass))]
    const heads = from.map((x) => x.next())
    for (;;) {
      let least = -1
      for (const [i, h] of heads.entries()) if (!h.done && (least < 0 || h.value.version < (heads[least]!.value as Rec).version)) least = i
      if (least < 0) return
      yield heads[least]!.value as Rec
      heads[least] = from[least]!.next()
    }
  }
  private *deleted(through: number, pass: number): Generator<Rec> {
    for (const d of this.sql.run('select version, tab, key from mofu_tombstones where version > ? order by version', through)) {
      if (this.telling[d.tab as string]) yield { format: 1, actor: this.actor, pass, version: d.version as number, kind: 'gone', table: d.tab as string, key: JSON.parse(d.key as string) as Key }
    }
  }
  private *written(t: Table, through: number, pass: number): Generator<Rec> {
    const of = this.telling[t.name]!
    const without = of === true ? [] : of.without
    for (const row of t.since(through)) {
      const values = without.length === 0 ? row.values : Object.fromEntries(Object.entries(row.values).filter(([c]) => !without.includes(c)))
      yield { format: 1, actor: this.actor, pass, version: row.version, kind: 'row', table: t.name, key: row.key, values, visibility: row.visibility, follows: follows(t, row) }
    }
  }
}

/** The keys of the rows one follows, the nearest first. */
function follows(t: Table, row: Row): Key[] {
  const out: Key[] = []
  for (let values: Values | undefined = row.values; t.parent && values; t = t.parent) {
    const key = t.by.map((c) => values![c]!)
    out.push(key)
    values = t.parent.parent ? t.parent.get(key)?.values : undefined
  }
  return out
}
