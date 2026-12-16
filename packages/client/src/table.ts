import type { TableDefinition } from '@mofu-sync/definition'
import type { Value } from '@mofu-sync/server'

/** A synced table on a device: as the definition has it, and the column that names the sync actor a row belongs to. */
export type SyncedTable = TableDefinition & { actor: string }

const name = (x: string) => `"${x.replaceAll('"', '""')}"`
const text = (x: string) => `'${x.replaceAll("'", "''")}'`
const at = (from: string, i: number) => `json_extract(${from}, '$[${i}]')`

/**
 * The statements for one table. Many rows are read or written by one statement, given to it as JSON: in a browser each
 * statement is a message to a worker and back.
 */
export class Table {
  readonly def: SyncedTable
  readonly columns: string[]
  readonly counters: Set<string>
  /** The device has all of it. Otherwise it has the partitions and the pages it asked for. */
  readonly whole: boolean
  private t: string
  private actor: string
  private types: Map<string, string>
  constructor(def: SyncedTable) {
    this.def = def
    this.t = name(def.name)
    this.actor = name(def.actor)
    this.whole = !def.partitionBy && !def.paged
    this.columns = def.columns.map((c) => c.name)
    this.counters = new Set(def.columns.filter((c) => c.representation === 'counter').map((c) => c.name))
    this.types = new Map(def.columns.map((c) => [c.name, c.type]))
  }

  /** The partition of a row, as `mofu_partitions` has it: its value as JSON. A table that is not partitioned is one, of null. */
  partitionOf(values: Record<string, Value>): string {
    return JSON.stringify(this.def.partitionBy ? values[this.def.partitionBy] : null)
  }

  /** A key as `mofu_rows` has it: each column as SQLite's `quote` writes it. A whole number from JSON is made the real it is in the table. */
  private keyFrom(json: string) {
    return this.def.key.map((c, i) => `quote(${at(json, i)}${this.types.get(c) === 'real' ? ' + 0.0' : ''})`).join(` || ',' || `)
  }
  private keyOf(row: 'NEW' | 'OLD') {
    return this.def.key.map((c) => `quote(${row}.${name(c)})`).join(` || ',' || `)
  }

  /** Given the actor three times, and the keys as JSON. `i` is the key's place among them. */
  get read() {
    return `select k.key as i, r.arrival, r.pending, r.mofu, ${this.columns.map((c, i) => `t.${name(c)} as c${i}`).join(', ')}
      from json_each(?) k left join mofu_rows r on r.actor = ? and r."table" = ${text(this.def.name)} and r."key" = ${this.keyFrom('k.value')}
      left join ${this.t} t on t.${this.actor} = ? and ${this.def.key.map((c, i) => `t.${name(c)} = ${at('k.value', i)}`).join(' and ')}`
  }
  /** The keys of all the rows of an actor. */
  get keys() {
    return `select json_array(${this.def.key.map(name).join(', ')}) as k from ${this.t} where ${this.actor} = ?`
  }
  /** The keys of the rows of one partition: given the actor, and the partition as JSON. */
  get keysIn() {
    return `${this.keys} and ${this.def.partitionBy ? name(this.def.partitionBy) : 'null'} is json_extract(?, '$')`
  }
  /** Asks for rows by their keys, where they are not held: given the actor, and the keys as JSON. */
  get ask() {
    return `insert or ignore into mofu_asked select ?1, ${text(this.def.name)}, value from json_each(?2)
      where not exists (select 1 from mofu_rows where actor = ?1 and "table" = ${text(this.def.name)} and "key" = ${this.keyFrom('value')} and coalesce(arrival, mofu ->> '$.was.arrival') is not null)`
  }
  /** Given the actor, and JSON: for each row its values in the order of the columns. */
  get insert() {
    return `insert into ${this.t} (${[this.def.actor, ...this.columns].map(name).join(', ')}) select ?, ${this.columns.map((_, i) => at('value', i)).join(', ')} from json_each(?)`
  }
  get update() {
    const set = this.columns.map((c, i) => [c, i] as const).filter(([c]) => !this.def.key.includes(c))
    return `update ${this.t} set ${set.map(([c, i]) => `${name(c)} = ${at('k.value', i)}`).join(', ')} from json_each(?) k where ${this.t}.${this.actor} = ? and ${this.def.key.map((c) => `${this.t}.${name(c)} = ${at('k.value', this.columns.indexOf(c))}`).join(' and ')}`
  }
  /** Given the actor and the keys as JSON. */
  get delete() {
    return `delete from ${this.t} where ${this.actor} = ? and (${this.def.key.map(name).join(', ')}) in (select ${this.def.key.map((_, i) => at('value', i)).join(', ')} from json_each(?))`
  }
  /** Given the actor and JSON: `k` the key, `a` the arrival, `p` 1 where it is pending and null where not, `m` the rest. */
  get keep() {
    return `insert into mofu_rows select ?, ${text(this.def.name)}, ${this.keyFrom("value -> '$.k'")}, value ->> '$.a', value ->> '$.p', value -> '$.m' from json_each(?) where true
      on conflict do update set arrival = excluded.arrival, pending = excluded.pending, mofu = excluded.mofu`
  }
  get forget() {
    return `delete from mofu_rows where actor = ? and "table" = ${text(this.def.name)} and "key" in (select ${this.keyFrom('value')} from json_each(?))`
  }
  /** The operations on some keys that are after a seq, in order. */
  get operations() {
    return `select seq, op from mofu_outbox where actor = ? and "table" = ${text(this.def.name)} and seq > ? and "key" in (select ${this.keyFrom('value')} from json_each(?)) order by seq`
  }

  /**
   * What records the app's writes, in their own transaction. A conflict clause of the statement that fires a trigger is
   * taken over by the statements in it, so none here rests on one.
   */
  get triggers(): { name: string; sql: string }[] {
    const t = text(this.def.name)
    const values = (row: 'NEW' | 'OLD', of = this.columns) => `json_object(${of.map((c) => `${text(c)}, ${row}.${name(c)}`).join(', ')})`
    const key = (row: 'NEW' | 'OLD') => `json_array(${this.def.key.map((c) => `${row}.${name(c)}`).join(', ')})`
    const here = (row: 'NEW' | 'OLD') => `actor = ${row}.${this.actor} and "table" = ${t} and "key" = ${this.keyOf(row)}`
    const loud = `(select quiet from mofu_client) = 0`
    const seq = `(select seq from mofu_client)`
    const record = (row: 'NEW' | 'OLD', op: string) => `
      insert into mofu_actors (name, last_batch) select ${row}.${this.actor}, seq from mofu_client where not exists (select 1 from mofu_actors where name = ${row}.${this.actor});
      update mofu_client set seq = seq + 1;
      insert into mofu_outbox (seq, actor, "table", "key", op) select ${seq}, ${row}.${this.actor}, ${t}, ${this.keyOf(row)}, ${op};`
    /** The confirmed row is set aside by the first write to it. */
    const aside = `case when pending then mofu else json_set(mofu, '$.was', json_object('gens', mofu -> '$.gens', 'arrival', arrival, 'versions', mofu -> '$.versions', 'restarted', mofu -> '$.restarted', 'values', ${values('OLD')})) end`
    const written = this.columns.filter((c) => !this.def.key.includes(c) && c !== this.def.partitionBy)
    const each = (of: string[], about: (c: string) => string) => (of.length === 0 ? `json('{}')` : `json((select json_group_object(c, json(w)) from (${of.map((c) => `select ${text(c)} as c, ${about(c)} as w where OLD.${name(c)} is not NEW.${name(c)}`).join(' union all ')})))`)
    const path = (of: string, c: string) => text(`$.${of}.${JSON.stringify(c)}`)
    const fixed = [this.def.actor, ...this.def.key, ...(this.def.partitionBy ? [this.def.partitionBy] : [])].map((c) => `OLD.${name(c)} is not NEW.${name(c)}`).join(' or ')
    const make = (what: string, event: string, when: string, body: string) => {
      const made = `mofu_${what}_${this.def.name}`
      return { name: made, sql: `create trigger ${name(made)} after ${event} on ${this.t} when ${loud} and ${when} begin ${body} end` }
    }
    const insert = `
      select raise(abort, 'a synced row was replaced: update it, or delete it and insert it again') where exists (select 1 from mofu_rows where ${here('NEW')} and mofu ->> '$.gens[0]' is not null);
      ${record('NEW', `json_object('kind', 'insert', 'key', ${key('NEW')}, 'gen', lower(hex(randomblob(8))), 'values', ${values('NEW')},
        'after', (select op ->> '$.gen' from mofu_outbox where ${here('NEW')} and op ->> '$.kind' = 'delete' order by seq desc limit 1), 'seen', (select seen from mofu_actors where name = NEW.${this.actor}))`)}
      update mofu_rows set mofu = json_set(mofu, '$.gens', json_array((select op ->> '$.gen' from mofu_outbox where seq = ${seq})), '$.versions', json('{}'), '$.restarted', json('{}')) where ${here('NEW')};
      insert into mofu_rows select NEW.${this.actor}, ${t}, ${this.keyOf('NEW')}, null, 1, json_object('gens', json_array(op ->> '$.gen'), 'versions', json('{}'), 'restarted', json('{}'), 'was', null)
        from mofu_outbox where seq = ${seq} and not exists (select 1 from mofu_rows where ${here('NEW')});`
    return [
      make('insert', 'insert', `NEW.${this.actor} is not null`, insert),
      // A row that was the app's alone is given to a sync actor.
      make('join', 'update', `OLD.${this.actor} is null and NEW.${this.actor} is not null`, insert),
      make('update', 'update', `OLD.${this.actor} is not null and (${[fixed, ...written.map((c) => `OLD.${name(c)} is not NEW.${name(c)}`)].join(' or ')})`, `
      select raise(abort, 'the key, the sync actor and the partition of a synced row cannot change') where ${fixed};
      ${record('OLD', `json_object('kind', 'update', 'key', ${key('OLD')}, 'gen', mofu ->> '$.gens[0]',
        'values', ${each(written.filter((c) => !this.counters.has(c)), (c) => `json_object('value', NEW.${name(c)}, 'base', coalesce(mofu ->> ${path('versions', c)}, arrival, 0), 'on', mofu ->> ${path('restarted', c)})`)},
        'amounts', ${each(written.filter((c) => this.counters.has(c)), (c) => `json_object('amount', NEW.${name(c)} - OLD.${name(c)}, 'on', mofu ->> ${path('restarted', c)})`)}) from mofu_rows where ${here('OLD')}`)}
      update mofu_rows set mofu = ${aside}, pending = 1 where ${here('OLD')};`),
      make('delete', 'delete', `OLD.${this.actor} is not null`, `
      ${record('OLD', `json_object('kind', 'delete', 'key', ${key('OLD')}, 'gen', mofu ->> '$.gens[0]') from mofu_rows where ${here('OLD')}`)}
      update mofu_rows set mofu = json_set(${aside}, '$.gens', json('[]'), '$.versions', json('{}'), '$.restarted', json('{}')), arrival = null, pending = 1 where ${here('OLD')};`),
    ]
  }
}
