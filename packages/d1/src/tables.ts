import type { Manifest, TableDefinition } from '@mofu-sync/definition'
import type { Rec } from '@mofu-sync/server'

// The rules by which a projection keeps rows from what actors tell a stream
// (website/content/docs/architecture/(infrastructure)/downstream.mdx). Each record is statements that look only at versions and
// passes, so records may come twice, late and in any order, and to several readers at once, and it comes to the same.

const q = (name: string) => `"${name.replaceAll('"', '""')}"`
/** The columns a projected table has more than the actor's. */
const more = ['actor', 'version', 'pass', 'hiddenFrom', 'visibleTo']

/** How many values D1 takes in one statement. */
const BOUND = 100

const unbase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

type Known = {
  def: TableDefinition
  /** The tables of the rows a row follows, the nearest first, and the tables whose rows follow this one's, however far down. */
  above: string[]
  below: string[]
}

export class Tables {
  private tables = new Map<string, Known>()

  constructor(manifest: Manifest) {
    for (const def of manifest.tables) {
      if (def.name.startsWith('mofu_')) throw new Error(`a projection keeps its own notes in tables named mofu_…, and "${def.name}" is one of the app's`)
      for (const c of def.columns) if (more.includes(c.name)) throw new Error(`a projected table has a column "${c.name}" of its own, and "${def.name}" has one too`)
      this.tables.set(def.name, { def, above: [], below: [] })
    }
    for (const t of this.tables.values()) {
      for (let at = t.def; at.parent; at = this.tables.get(at.parent.table)!.def) {
        t.above.push(at.parent.table)
        this.tables.get(at.parent.table)!.below.push(t.def.name)
      }
    }
    // D1 takes a hundred values in a statement, and a row is written by one: its columns, its key again, the rows it follows, and seven more.
    for (const { def, above } of this.tables.values()) {
      const most = BOUND - 7 - def.key.length - 2 * above.length
      if (def.columns.length > most) throw new Error(`a projection writes a row in one statement, of which D1 takes ${BOUND} values: "${def.name}" has ${def.columns.length} columns, and may have ${most}`)
    }
  }

  /** The tables are made where there are none, and given the columns they lack. Other indexes are the app's. */
  async setUp(db: D1Database): Promise<void> {
    const made = [
      'create table if not exists mofu_gone (actor text not null, tab text not null, key text not null, version integer not null, at integer not null, primary key (actor, tab, key)) without rowid',
      'create table if not exists mofu_large (actor text not null, tab text not null, key text not null, version integer not null, primary key (actor, tab, key)) without rowid',
      'create table if not exists mofu_whole (actor text primary key, pass integer not null, version integer not null) without rowid',
      'create table if not exists mofu_follows (actor text not null, tab text not null, key text not null, level integer not null, of_tab text not null, of_key text not null, primary key (actor, tab, key, level)) without rowid',
      'create index if not exists mofu_follows_of on mofu_follows (actor, of_tab, of_key)',
      'create table if not exists mofu_reader (one integer primary key check (one = 1), read_at integer not null)',
      'create table if not exists mofu_asking (actor text primary key) without rowid',
    ]
    const all = [...this.tables.values()]
    for (const { def } of all) {
      // Only the key is sure to be told: an actor may leave any other column out.
      const columns = def.columns.map((c) => `${q(c.name)} ${c.type}${def.key.includes(c.name) ? ' not null' : ''}`)
      made.push(`create table if not exists ${q(def.name)} (actor text not null, ${columns.join(', ')}, version integer not null, pass integer not null, hiddenFrom text not null default '[]', visibleTo text, primary key (actor, ${def.key.map(q).join(', ')}))`)
    }
    await db.batch(made.map((s) => db.prepare(s)))
    const has = await db.batch<{ name: string }>(all.map(({ def }) => db.prepare(`pragma table_info(${q(def.name)})`)))
    const lacking = all.flatMap(({ def }, i) => {
      const there = new Set(has[i]!.results.map((r) => r.name))
      return def.columns.filter((c) => !there.has(c.name)).map((c) => `alter table ${q(def.name)} add column ${q(c.name)} ${c.type}`)
    })
    if (lacking.length > 0) await db.batch(lacking.map((s) => db.prepare(s)))
  }

  /**
   * Everything of the actors that are not noted in `mofu_asking` is deleted, where no reader has read since `since`. For a reader
   * that was away for longer than the stream keeps records: an actor that ended meanwhile told so, and that record is gone.
   */
  forget(db: D1Database, since: number): D1PreparedStatement[] {
    const of = ['mofu_gone', 'mofu_large', 'mofu_whole', 'mofu_follows', ...[...this.tables.keys()].map(q)]
    return of.map((t) => db.prepare(`delete from ${t} where actor not in (select actor from mofu_asking) and not exists (select 1 from mofu_reader where read_at >= ?1)`).bind(since))
  }

  /** What one record comes to. None, of a table this projection does not know: its definition is older than the actor's. */
  statements(db: D1Database, r: Rec, now: number): D1PreparedStatement[] {
    const say = (sql: string, ...values: unknown[]) => db.prepare(sql).bind(...values)
    if (r.kind === 'all') {
      const out = [say('insert into mofu_whole (actor, pass, version) values (?1, ?2, ?3) on conflict (actor) do update set pass = excluded.pass, version = excluded.version where excluded.pass > mofu_whole.pass', r.actor, r.pass, r.version)]
      // What an earlier pass told of and this one did not is gone, whoever forgot to say so.
      for (const t of this.tables.values()) {
        out.push(say(`delete from ${q(t.def.name)} where actor = ?1 and pass < ?2 and version <= ?3`, r.actor, r.pass, r.version))
        if (t.above.length > 0) out.push(say(`delete from mofu_follows where actor = ?1 and tab = ?2 and not exists (${this.held(t, 'mofu_follows.key')})`, r.actor, t.def.name))
      }
      return out
    }
    const t = this.tables.get(r.table)
    if (!t) return []
    const name = q(t.def.name)
    const key = JSON.stringify(r.key)
    // ?1 the actor, ?2 the table, ?3 the key as text, ?4 the version, and the key's values from ?5.
    const first = [r.actor, r.table, key, r.version]
    const mine = t.def.key.map((c, i) => `${q(c)} = ?${5 + i}`).join(' and ')
    const forgotten = () => (t.above.length > 0 ? [say(`delete from mofu_follows where actor = ?1 and tab = ?2 and key = ?3 and not exists (select 1 from ${name} where actor = ?1 and ${mine})`, ...first, ...r.key)] : [])

    if (r.kind === 'gone') {
      const out = [
        say('insert into mofu_gone (actor, tab, key, version, at) values (?1, ?2, ?3, ?4, ?5) on conflict (actor, tab, key) do update set version = max(version, excluded.version), at = max(at, excluded.at)', ...first, now),
        say(`delete from ${name} where actor = ?1 and version < ?4 and ${mine}`, ...first, ...r.key),
        ...forgotten(),
      ]
      // What follows it is deleted with it, where it is not newer.
      for (const below of t.below) {
        const b = this.tables.get(below)!
        const following = 'select key from mofu_follows where actor = ?1 and of_tab = ?2 and of_key = ?3 and tab = ?5'
        const keys = b.def.key.map((_, i) => `json_extract(key, '$[${i}]')`).join(', ')
        out.push(say(`delete from ${q(below)} where actor = ?1 and version < ?4 and (${b.def.key.map(q).join(', ')}) in (select ${keys} from mofu_follows where actor = ?1 and of_tab = ?2 and of_key = ?3 and tab = ?5)`, ...first, below))
        out.push(say(`delete from mofu_follows where actor = ?1 and tab = ?5 and key in (${following}) and not exists (${this.held(b, 'mofu_follows.key')})`, ...first, below))
      }
      return out
    }
    if (r.kind === 'large') {
      // The row is there, and so are those that follow it: only what was kept of itself is out of date.
      return [
        say('insert into mofu_large (actor, tab, key, version) values (?1, ?2, ?3, ?4) on conflict (actor, tab, key) do update set version = max(version, excluded.version)', ...first),
        say(`delete from ${name} where actor = ?1 and version < ?4 and ${mine}`, ...first, ...r.key),
        ...forgotten(),
      ]
    }

    // A row, unless something newer is known: itself at a greater version, that it is too large, its gone, the gone of a row it
    // follows, or the all of a later pass that it was not in.
    const columns = t.def.columns
    const from = 5 + r.key.length
    const [pass, hidden, visible] = [from, from + 1, from + 2]
    const values = columns.map((c) => {
      const v = r.values[c.name] ?? null
      return c.type === 'blob' && typeof v === 'string' ? unbase64(v) : v
    })
    const followed = r.follows.map((k, i) => [t.above[i]!, JSON.stringify(k)] as const)
    const at = from + 3 + columns.length
    const gone = ['(tab = ?2 and key = ?3)', ...followed.map((_, i) => `(tab = ?${at + 2 * i} and key = ?${at + 2 * i + 1})`)].join(' or ')
    const set = [...columns.filter((c) => !t.def.key.includes(c.name)).map((c) => c.name), 'version', 'pass', 'hiddenFrom', 'visibleTo'].map((c) => `${q(c)} = excluded.${q(c)}`).join(', ')
    const out = [
      say(
        `insert into ${name} (actor, ${columns.map((c) => q(c.name)).join(', ')}, version, pass, hiddenFrom, visibleTo)
         select ?1, ${columns.map((_, i) => `?${from + 3 + i}`).join(', ')}, ?4, ?${pass}, ?${hidden}, ?${visible}
         where not exists (select 1 from mofu_large where actor = ?1 and tab = ?2 and key = ?3 and version > ?4)
           and not exists (select 1 from mofu_gone where actor = ?1 and version > ?4 and (${gone}))
           and not exists (select 1 from mofu_whole where actor = ?1 and pass > ?${pass} and version >= ?4)
         on conflict (actor, ${t.def.key.map(q).join(', ')}) do update set ${set}
           where excluded.version > ${name}.version or (excluded.version = ${name}.version and excluded.pass > ${name}.pass)`,
        ...first, ...r.key, r.pass,
        JSON.stringify(r.visibility && 'exclude' in r.visibility ? r.visibility.exclude : []),
        r.visibility && 'include' in r.visibility ? JSON.stringify(r.visibility.include) : null,
        ...values, ...followed.flat(),
      ),
    ]
    if (t.above.length > 0) {
      // Which rows it follows, where what is kept of it is what this record says: by that the gone of one of them finds it.
      const held = `exists (select 1 from ${name} where actor = ?1 and version = ?4 and pass = ?${pass} and ${mine})`
      for (const [i, [tab, k]] of followed.entries()) {
        out.push(say(`insert into mofu_follows (actor, tab, key, level, of_tab, of_key) select ?1, ?2, ?3, ?${pass + 1}, ?${pass + 2}, ?${pass + 3} where ${held}
          on conflict (actor, tab, key, level) do update set of_tab = excluded.of_tab, of_key = excluded.of_key`, ...first, ...r.key, r.pass, i, tab, k))
      }
      out.push(say(`delete from mofu_follows where actor = ?1 and tab = ?2 and key = ?3 and level >= ?${pass + 1} and ${held}`, ...first, ...r.key, r.pass, followed.length))
    }
    return out
  }

  /** A query for the row of `t` whose key is the JSON text `key` names, of the actor ?1. */
  private held(t: Known, key: string): string {
    return `select 1 from ${q(t.def.name)} r where r.actor = ?1 and ${t.def.key.map((c, i) => `r.${q(c)} = json_extract(${key}, '$[${i}]')`).join(' and ')}`
  }
}
