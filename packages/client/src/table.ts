import { rowMax, type TableDefinition } from '@mofu-sync/definition'
import type { Merged } from '@mofu-sync/definition/merge'
import type { Operation, Value, Values } from '@mofu-sync/server'

/**
 * A synced table on a device: as the definition has it, and the kind of sync actor it is of. The column that says which one a row
 * belongs to has that name too, and holds its id. In Mofu's own tables an actor is named by both: `workspace/3f9c`.
 */
export type SyncedTable = TableDefinition & { actor: string }

const name = (x: string) => `"${x.replaceAll('"', '""')}"`
const text = (x: string) => `'${x.replaceAll("'", "''")}'`
const path = (of: string, c: string) => text(`$.${of}.${JSON.stringify(c)}`)
const at = (from: string, i: number) => `json_extract(${from}, '$[${i}]')`

// SQLite's JSON holds no bytes. On a device they are hex wherever they are not in the app's own table, for SQLite reads and writes
// that, and base64 in a message.
type Bytes = { toHex(): string; toBase64(): string }
const bytesOf = Uint8Array as unknown as { fromHex(hex: string): Uint8Array & Bytes; fromBase64(text: string): Uint8Array & Bytes }
export const toHex = (bytes: Uint8Array | ArrayBuffer) =>
  ((bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)) as unknown as Bytes).toHex()
export const fromHex = (hex: string): Uint8Array => bytesOf.fromHex(hex)

/**
 * The statements for one table. Many rows are read or written by one statement, given to it as JSON: in a browser each
 * statement is a message to a worker and back.
 */
/** The most bytes the operations of one atomic transaction may be, as the outbox keeps them: no more than one batch holds. */
export const atomicMax = 1_000_000
/** The bytes of a value, as `rowMax` counts them, in SQL any SQLite runs alike. A text is counted as its bytes in a database whose encoding is UTF-8. */
export const sizeOf = (value: string) =>
  `case typeof(${value}) when 'null' then 0 when 'integer' then 8 when 'real' then 8 else length(cast(${value} as blob)) end`

export class Table {
  readonly def: SyncedTable
  readonly columns: string[]
  readonly counters: Set<string>
  /** The columns that hold a set: a JSON array, written whole by the app, of which a write is what it put in and took out. */
  readonly sets: Set<string>
  /** The columns that hold a map: a JSON object, written whole by the app, of which a write is the keys it set and removed. */
  readonly maps: Set<string>
  /** The columns that merge, and what merges them. */
  readonly merging = new Map<string, Merged>()
  readonly blobs: ReadonlySet<string>
  /** The table its rows follow the rows of, and those whose rows follow its own. */
  parent: Table | undefined
  readonly followed: Table[] = []
  /** The columns that say where a row is, beside its key. They never change. */
  readonly placed: readonly string[]
  private t: string
  private actor: string
  private types: Map<string, string>
  constructor(def: SyncedTable, formats: ReadonlyMap<string, Merged> = new Map()) {
    this.def = def
    this.t = name(def.name)
    this.actor = name(def.actor)
    this.placed = def.partitionBy ? [def.partitionBy] : (def.parent?.by ?? [])
    this.columns = def.columns.map((c) => c.name)
    this.counters = new Set(def.columns.filter((c) => c.representation === 'counter').map((c) => c.name))
    this.sets = new Set(def.columns.filter((c) => c.representation === 'set').map((c) => c.name))
    this.maps = new Set(def.columns.filter((c) => c.representation === 'map').map((c) => c.name))
    this.types = new Map(def.columns.map((c) => [c.name, c.type]))
    this.blobs = new Set(def.columns.filter((c) => c.type === 'blob').map((c) => c.name))
    for (const c of def.columns) {
      if (c.representation !== 'payload') continue
      const format = formats.get(c.format!)
      if (!format) throw new Error(`"${def.name}"."${c.name}" holds "${c.format}", and \`formats\` has no library for it`)
      this.merging.set(c.name, format)
    }
    if ([...def.key, ...this.placed].some((c) => this.blobs.has(c)))
      throw new Error(`"${def.name}" has bytes in its key, or where it says which partition or row it belongs to`)
  }

  /** The id of an actor, of its name. */
  private id(named: string) {
    return `substr(${named}, ${this.def.actor.length + 2})`
  }
  /** The name of the actor a row belongs to. */
  private named(row: 'NEW' | 'OLD') {
    return `${text(`${this.def.actor}/`)} || ${row}.${this.actor}`
  }

  /** Two documents as one. With none, the other stands. */
  join(c: string, here: Value, arriving: Value): Value {
    if (arriving === null || here === arriving) return here
    return here === null ? arriving : toHex(this.merging.get(c)!.merge(fromHex(here as string), fromHex(arriving as string)))
  }
  /** What one document has that another has not, or the whole of it where the format cannot say. */
  diff(c: string, document: Value, here: Value): string {
    const { diff } = this.merging.get(c)!
    return here === null || !diff ? (document as string) : toHex(diff(fromHex(document as string), fromHex(here as string)))
  }
  /** Values as a message has them, as they are here, and the other way. */
  arrived(values: Values): Values {
    return this.each(values, (v) => toHex(bytesOf.fromBase64(v)))
  }
  private sent = (hex: string) => bytesOf.fromHex(hex).toBase64()
  private each(values: Values, as: (v: string) => string): Values {
    return this.blobs.size === 0
      ? values
      : Object.fromEntries(Object.entries(values).map(([c, v]) => [c, v !== null && this.blobs.has(c) ? as(v as string) : v]))
  }
  said(op: Operation): Operation {
    if (this.blobs.size === 0 || op.kind === 'delete') return op
    if (op.kind === 'insert') return { ...op, values: this.each(op.values, this.sent) }
    const { values = {}, payloads = {} } = op
    return {
      ...op,
      values: Object.fromEntries(
        Object.entries(values).map(([c, w]) => [c, { ...w, value: this.each({ [c]: w.value }, this.sent)[c]! }]),
      ),
      payloads: Object.fromEntries(Object.entries(payloads).map(([c, w]) => [c, { ...w, payload: this.sent(w.payload) }])),
    }
  }

  /** It is asked for, by the partition or by the page. A table that is not is held whole, or with the rows it follows. */
  get asked(): boolean {
    return !!this.def.partitionBy || this.def.paged
  }
  /** The key of the row that one with these values follows. */
  parentOf(values: Record<string, Value>): Value[] {
    return this.placed.map((c) => values[c]!)
  }

  /** The partition of a row, as `mofu_partitions` has it: its value as JSON. A table that is not partitioned is one, of null. */
  partitionOf(values: Record<string, Value>): string {
    return JSON.stringify(this.def.partitionBy ? values[this.def.partitionBy] : null)
  }

  /** A key as `mofu_rows` has it: each column as SQLite's `quote` writes it. A whole number from JSON is made the real it is in the table. */
  private keyFrom(json: string) {
    return this.def.key.map((c, i) => `quote(${at(json, i)}${this.types.get(c) === 'real' ? ' + 0.0' : ''})`).join(` || ',' || `)
  }
  private keyOf(row: 'NEW' | 'OLD', columns = this.def.key) {
    return columns.map((c) => `quote(${row}.${name(c)})`).join(` || ',' || `)
  }

  /** Given the actor three times, and the keys as JSON. `i` is the key's place among them. */
  get read() {
    return `select k.key as i, r.arrival, r.pending, r.mofu, ${this.columns.map((c, i) => `t.${name(c)} as c${i}`).join(', ')}
      from json_each(?) k left join mofu_rows r on r.actor = ? and r."table" = ${text(this.def.name)} and r."key" = ${this.keyFrom('k.value')}
      left join ${this.t} t on t.${this.actor} collate binary = ${this.id('?')} and ${this.def.key.map((c, i) => `t.${name(c)} collate binary = ${at('k.value', i)}`).join(' and ')}`
  }
  /** The keys of all the rows of an actor. */
  get keys() {
    return `select json_array(${this.def.key.map(name).join(', ')}) as k from ${this.t} where ${this.actor} collate binary = ${this.id('?1')}`
  }
  /** The keys of the rows set aside: the app sees another than what is confirmed, or none. Given the actor. */
  get aside() {
    return `select json_array(${this.def.key.map((c) => `mofu ->> ${path('was.values', c)}`).join(', ')}) as k from mofu_rows where actor = ?1 and "table" = ${text(this.def.name)} and pending and mofu ->> '$.was' is not null`
  }
  /**
   * The keys of the rows that follow the rows of a table that `mofu_moved` names: given the actor, and that table. Beside the rows the
   * app sees they are those that went from its sight with the row they follow, and those it made that are not seen.
   */
  get following() {
    const follow = (column: (c: string) => string) =>
      `(${this.placed.map(column).join(', ')}) in (select ${this.placed.map((_, i) => at('"key"', i)).join(', ')} from mofu_moved where "table" = ?2)`
    return `${this.keys} and ${follow(c => name(c) + ' collate binary')}
      union ${this.aside} and ${follow((c) => `mofu ->> ${path('was.values', c)}`)}
      union select op -> '$.key' from mofu_outbox where actor = ?1 and "table" = ${text(this.def.name)} and op ->> '$.kind' = 'insert' and ${follow((c) => `op ->> ${path('values', c)}`)}`
  }
  /** The keys of the rows of one partition: given the actor, and the partition as JSON. */
  get keysIn() {
    return `${this.keys} and ${this.def.partitionBy ? name(this.def.partitionBy) : 'null'} collate binary is json_extract(?2, '$')`
  }
  /** Asks for rows by their keys, where they are not held: given the actor, and the keys as JSON. */
  get ask() {
    return `insert or ignore into mofu_asked select ?1, ${text(this.def.name)}, value from json_each(?2)
      where not exists (select 1 from mofu_rows where actor = ?1 and "table" = ${text(this.def.name)} and "key" = ${this.keyFrom('value')} and coalesce(arrival, mofu ->> '$.was.arrival') is not null)`
  }
  private given(from: string, c: string) {
    const value = at(from, this.columns.indexOf(c))
    return this.blobs.has(c) ? `unhex(${value})` : value
  }
  /** Given the actor, and JSON: for each row its values in the order of the columns. */
  get insert() {
    // Imported conflict policies must not replace a different actor or
    // ignore a remote row while advancing the cursor.
    return `insert or abort into ${this.t} (${[this.def.actor, ...this.columns].map(name).join(', ')}) select ${this.id('?')}, ${this.columns.map((c) => this.given('value', c)).join(', ')} from json_each(?)`
  }
  get update() {
    const is = (c: string) => `${name(c)} = ${this.given('k.value', c)}`
    return `update or abort ${this.t} set ${this.columns
      .filter((c) => !this.def.key.includes(c))
      .map(is)
      .join(
        ', ',
      )} from json_each(?) k where ${this.t}.${this.actor} collate binary = ${this.id('?')} and ${this.def.key.map((c) => `${this.t}.${name(c)} collate binary = ${this.given('k.value', c)}`).join(' and ')}`
  }
  /** Given the actor and the keys as JSON. */
  get delete() {
    return `delete from ${this.t} where ${this.actor} collate binary = ${this.id('?')} and (${this.def.key.map(c => name(c) + ' collate binary').join(', ')}) in (select ${this.def.key.map((_, i) => at('value', i)).join(', ')} from json_each(?))`
  }
  /** Given the actor and JSON: `k` the key, `a` the arrival, `p` 1 where it is pending and null where not, `m` the rest. */
  get keep() {
    return `insert into mofu_rows select ?, ${text(this.def.name)}, ${this.keyFrom("value -> '$.k'")}, value ->> '$.a', value ->> '$.p', value -> '$.m' from json_each(?) where true
      on conflict do update set arrival = excluded.arrival, pending = excluded.pending, mofu = excluded.mofu`
  }
  /** Every row of an actor leaves, and nothing is said of it. */
  get clear() {
    return `delete from ${this.t} where ${this.actor} collate binary = ${this.id('?')}`
  }
  /** One that names an actor, where nothing is kept of any row of the table. */
  get unknown() {
    return `select 1 from ${this.t} where ${this.actor} is not null and not exists (select 1 from mofu_rows where "table" = ${text(this.def.name)}) limit 1`
  }
  get forget() {
    return `delete from mofu_rows where actor = ? and "table" = ${text(this.def.name)} and "key" in (select ${this.keyFrom('value')} from json_each(?))`
  }
  /** The operations on some keys, in order. */
  get operations() {
    return `select seq, op from mofu_outbox where actor = ? and "table" = ${text(this.def.name)} and "key" in (select ${this.keyFrom('value')} from json_each(?)) order by seq`
  }

  /**
   * What records the app's writes, in their own transaction. A conflict clause of the statement that fires a trigger is
   * taken over by the statements in it, so none here rests on one.
   */
  get triggers(): { name: string; sql: string }[] {
    const t = text(this.def.name)
    const held = (row: 'NEW' | 'OLD', c: string) =>
      this.blobs.has(c) ? `iif(${row}.${name(c)} is null, null, lower(hex(${row}.${name(c)})))` : `${row}.${name(c)}`
    const values = (row: 'NEW' | 'OLD') => `json_object(${this.columns.map((c) => `${text(c)}, ${held(row, c)}`).join(', ')})`
    const key = (row: 'NEW' | 'OLD') => `json_array(${this.def.key.map((c) => `${row}.${name(c)}`).join(', ')})`
    const here = (row: 'NEW' | 'OLD') => `actor = ${this.named(row)} and "table" = ${t} and "key" = ${this.keyOf(row)}`
    const seq = `(select seq from mofu_client)`
    /** The atomic transaction a write is made in, where one is open for its sync actor. */
    const atomic = (row: 'NEW' | 'OLD') => `(select id from mofu_atomic where actor = ${this.named(row)})`
    /** When a write is made, by this device's clock, in milliseconds: what a column resolved by the latest edit is judged by. */
    const now = `cast((julianday('now') - 2440587.5) * 86400000 as integer)`
    const record = (row: 'NEW' | 'OLD', op: string) => `
      select raise(abort, 'a row of another sync actor is written in an atomic transaction') where exists (select 1 from mofu_atomic where actor is not ${this.named(row)});
      insert into mofu_actors (name, last_batch) select ${this.named(row)}, seq from mofu_client where not exists (select 1 from mofu_actors where name = ${this.named(row)});
      update mofu_client set seq = seq + 1;
      insert into mofu_outbox (seq, actor, "table", "key", op) select ${seq}, ${this.named(row)}, ${t}, ${this.keyOf(row)}, ${op};
      update mofu_atomic set bytes = bytes + (select length(cast(op as blob)) from mofu_outbox where seq = ${seq}) where actor = ${this.named(row)};
      select raise(abort, 'the writes of one atomic transaction to a sync actor would be over ${atomicMax.toLocaleString('en')} bytes') where (select bytes from mofu_atomic where actor = ${this.named(row)}) > ${atomicMax};`
    /** The confirmed row is set aside by the first write to it. */
    const aside = `case when pending then mofu else json_set(mofu, '$.was', json_object('gens', mofu -> '$.gens', 'arrival', arrival, 'versions', mofu -> '$.versions', 'restarted', mofu -> '$.restarted', 'values', ${values('OLD')})) end`
    const written = this.columns.filter((c) => !this.def.key.includes(c) && !this.placed.includes(c))
    const sets = written.filter((c) => this.sets.has(c))
    const maps = written.filter((c) => this.maps.has(c))
    const logs = this.def.columns.filter((c) => c.format?.startsWith('mofu/operations/') && c.representation === 'map')
    const plain = written.filter((c) => !this.merging.has(c) && !this.sets.has(c) && !this.maps.has(c))
    /** The elements one row has in a set that the other has not: a text and a number are never one. */
    const only = (c: string, has: 'NEW' | 'OLD', not: 'NEW' | 'OLD') =>
      `json_each(${has}.${name(c)}) x where not exists (select 1 from json_each(${not}.${name(c)}) y where y.atom = x.atom and (y.type = 'text') = (x.type = 'text'))`
    const put = (c: string) => `exists (select 1 from ${only(c, 'NEW', 'OLD')}) or exists (select 1 from ${only(c, 'OLD', 'NEW')})`
    /** What a key holds, as its kind: an integer and a real are both a number, and 1 is never true. */
    const kind = (x: string) => `case when ${x}.type in ('integer', 'real') then 'number' else ${x}.type end`
    /** The keys one row sets in a map that the other does not set so, and those it has that the other has not. */
    const set = (c: string, has: 'NEW' | 'OLD', not: 'NEW' | 'OLD') =>
      `json_each(${has}.${name(c)}) x where not exists (select 1 from json_each(${not}.${name(c)}) y where y.key = x.key and y.atom is x.atom and ${kind('y')} = ${kind('x')})`
    const removed = (c: string) =>
      `json_each(OLD.${name(c)}) x where not exists (select 1 from json_each(NEW.${name(c)}) y where y.key = x.key)`
    const mapped = (c: string) => `exists (select 1 from ${set(c, 'NEW', 'OLD')}) or exists (select 1 from ${removed(c)})`
    /** No map: the server would refuse it. */
    const unmapped =
      this.maps.size === 0
        ? '0'
        : [...this.maps]
            .map(
              (c) =>
                `json_type(NEW.${name(c)}) is not 'object' or exists (select 1 from json_each(NEW.${name(c)}) where type in ('array', 'object'))`,
            )
            .join(' or ')
    const documents = [...this.merging.keys()]
    const differs = (c: string) => `OLD.${name(c)} collate binary is not NEW.${name(c)}`
    /** The operations that say a document was written, the one the row has now. */
    const saying = (
      c: string,
      gen = `in (select value from json_each(r.mofu, '$.gens'))`,
    ) => `${here('OLD')} and op -> ${path('payloads', c)} is not null and exists (select 1 from mofu_rows r where r.actor = mofu_outbox.actor and r."table" = mofu_outbox."table" and r."key" = mofu_outbox."key"
        and op ->> '$.gen' ${gen} and op ->> ${path('payloads', c).slice(0, -1)}.on' is r.mofu ->> ${path('restarted', c)})`
    /**
     * What a document holds is worked out as it is sent: one operation that waits says it of every write until then. It is of the
     * generation a write made now is of: one of another may be refused with the insert it came from.
     */
    const wrote = (c: string) =>
      `${differs(c)} and not exists (select 1 from mofu_outbox where ${saying(c, `= r.mofu ->> '$.gens[0]'`)} and seq > coalesce((select sent from mofu_actors where name = ${this.named('OLD')}), 0))`
    const each = (of: string[], about: (c: string) => string, when = differs) =>
      of.length === 0
        ? `json('{}')`
        : `json((select json_group_object(c, json(w)) from (${of.map((c) => `select ${text(c)} as c, ${about(c)} as w where ${when(c)}`).join(' union all ')})))`
    const fixed = [...new Set([this.def.actor, ...this.def.key, ...this.placed])].map(differs).join(' or ')
    const make = (what: string, event: string, when: string, body: string, mode = 0) => {
      const made = `mofu_${what}_${this.def.name}`
      return {
        name: made,
        sql: `create trigger ${name(made)} after ${event} on ${this.t} when (select quiet from mofu_client) = ${mode} and ${when} begin ${body} end`,
      }
    }
    /** The generation of the row it follows, as the app sees that. */
    const parent =
      this.parent &&
      `(select mofu ->> '$.gens[0]' from mofu_rows where actor = ${this.named('NEW')} and "table" = ${text(this.parent.def.name)} and "key" = ${this.keyOf('NEW', this.placed)})`
    /** What follows a deleted row is deleted too. It is no write of the app's: the delete of the row says it. */
    const follow = this.followed
      .map(
        (c) =>
          `delete from ${c.t} where ${c.actor} collate binary = OLD.${this.actor} and ${c.placed.map((by, i) => `${name(by)} collate binary = OLD.${name(this.def.key[i]!)}`).join(' and ')};`,
      )
      .join(' ')
    /** The app's document goes from its table, and the operations that say it was written are still to be sent, or handed back. */
    const save = documents
      .map(
        (c) => `
      update mofu_outbox set op = json_set(op, ${path('payloads', c).slice(0, -1)}.payload', ${held('OLD', c)}) where ${saying(c)} and OLD.${name(c)} is not null;`,
      )
      .join('')
    const hide = `${save}
      update mofu_rows set mofu = json_set(${aside}, '$.gens', json('[]'), '$.versions', json('{}'), '$.restarted', json('{}')), arrival = null, pending = 1 where ${here('OLD')};`
    const insert = `${
      parent
        ? `
      select raise(abort, 'the row this one follows is not here') where ${parent} is null;`
        : ''
    }
      select raise(abort, 'a synced row was replaced: update it, or delete it and insert it again') where exists (select 1 from mofu_rows where ${here('NEW')} and mofu ->> '$.gens[0]' is not null);
      ${record(
        'NEW',
        `json_object('kind', 'insert', 'atomic', ${atomic('NEW')}, 'key', ${key('NEW')}, 'gen', lower(hex(randomblob(8))), 'at', ${now}, 'values', ${values('NEW')},
        'after', (select op ->> '$.gen' from mofu_outbox where ${here('NEW')} and op ->> '$.kind' = 'delete' order by seq desc limit 1), 'seen', (select seen from mofu_actors where name = ${this.named('NEW')})${parent ? `, 'parent', ${parent}` : ''})`,
      )}
      update mofu_rows set mofu = json_set(mofu, '$.gens', json_array((select op ->> '$.gen' from mofu_outbox where seq = ${seq})), '$.versions', json('{}'), '$.restarted', json('{}')) where ${here('NEW')};
      insert into mofu_rows select ${this.named('NEW')}, ${t}, ${this.keyOf('NEW')}, null, 1, json_object('gens', json_array(op ->> '$.gen'), 'versions', json('{}'), 'restarted', json('{}'), 'was', null)
        from mofu_outbox where seq = ${seq} and not exists (select 1 from mofu_rows where ${here('NEW')});`
    const size = this.columns.map((c) => sizeOf(`NEW.${name(c)}`)).join(' + ')
    const large = `select raise(abort, 'a synced row of "${this.def.name.replaceAll("'", "''")}" would be over ${rowMax.toLocaleString('en')} bytes');`
    const noDocument = `select raise(abort, 'a document of "${this.def.name.replaceAll("'", "''")}" is written in an atomic transaction');`
    const noMap = `select raise(abort, 'a map of "${this.def.name.replaceAll("'", "''")}" is a JSON object whose keys hold texts, numbers, true, false or null');`
    return [
      // The server would refuse it. It is refused at once, as the app writes it, and never sent.
      ...logs.map(({ name: c }) =>
        make(
          'history_' + c,
          'update',
          `OLD.${this.actor} is not null and ${differs(c)} and exists (select key,atom,type from json_each(OLD.${name(c)}) except select key,atom,type from json_each(NEW.${name(c)}))`,
          "select raise(abort, 'an operation changed or disappeared: read and edit the latest value in a transaction');",
        ),
      ),
      make('large', 'insert', `NEW.${this.actor} is not null and ${size} > ${rowMax}`, large),
      make('larger', 'update', `NEW.${this.actor} is not null and ${size} > ${rowMax}`, large),
      ...(this.maps.size === 0
        ? []
        : [
            make('mapped', 'insert', `NEW.${this.actor} is not null and (${unmapped})`, noMap),
            make('mapping', 'update', `NEW.${this.actor} is not null and (${unmapped})`, noMap),
          ]),
      // What a document sends is worked out as it is sent, and by the operation that waits for it: it can be neither counted nor kept in a transaction.
      ...(documents.length === 0
        ? []
        : [
            make(
              'whole',
              'insert',
              `NEW.${this.actor} is not null and exists (select 1 from mofu_atomic) and (${documents.map((c) => `length(NEW.${name(c)}) > 0`).join(' or ')})`,
              noDocument,
            ),
            make(
              'wholly',
              'update',
              `NEW.${this.actor} is not null and exists (select 1 from mofu_atomic) and (${documents.map((c) => `${differs(c)} or (OLD.${this.actor} is null and length(NEW.${name(c)}) > 0)`).join(' or ')})`,
              noDocument,
            ),
          ]),
      make('insert', 'insert', `NEW.${this.actor} is not null`, insert),
      // A row that was the app's alone is given to a sync actor.
      make('join', 'update', `OLD.${this.actor} is null and NEW.${this.actor} is not null`, insert),
      make(
        'update',
        'update',
        `OLD.${this.actor} is not null and (${[fixed, ...plain.map(differs), ...sets.map((c) => `(${put(c)})`), ...maps.map((c) => `(${mapped(c)})`), ...documents.map((c) => `(${wrote(c)})`)].join(' or ')})`,
        `
      select raise(abort, 'the key and the sync actor of a synced row cannot change, nor its partition or the row it follows') where ${fixed};
      ${record(
        'OLD',
        `json_object('kind', 'update', 'atomic', ${atomic('OLD')}, 'key', ${key('OLD')}, 'gen', mofu ->> '$.gens[0]', 'at', ${now},
        'values', ${each(
          plain.filter((c) => !this.counters.has(c)),
          (c) =>
            `json_object('value', ${held('NEW', c)}, 'base', coalesce(mofu ->> ${path('versions', c)}, arrival, 0), 'on', mofu ->> ${path('restarted', c)})`,
        )},
        'amounts', ${each(
          plain.filter((c) => this.counters.has(c)),
          (c) => `json_object('amount', NEW.${name(c)} - OLD.${name(c)}, 'on', mofu ->> ${path('restarted', c)})`,
        )},
        'elements', ${each(sets, (c) => `json_object('added', json((select json_group_array(x.atom) from ${only(c, 'NEW', 'OLD')})), 'removed', json((select json_group_array(x.atom) from ${only(c, 'OLD', 'NEW')})), 'on', mofu ->> ${path('restarted', c)})`, put)},
        'entries', ${each(maps, (c) => `json_object('set', json((select json_group_object(x.key, case x.type when 'true' then json('true') when 'false' then json('false') else x.atom end) from ${set(c, 'NEW', 'OLD')})), 'removed', json((select json_group_array(x.key) from ${removed(c)})), 'on', mofu ->> ${path('restarted', c)})`, mapped)},
        'payloads', ${each(documents, (c) => `json_object('on', mofu ->> ${path('restarted', c)})`, wrote)}) from mofu_rows where ${here('OLD')}`,
      )}
      update mofu_rows set mofu = ${aside}, pending = 1 where ${here('OLD')};`,
      ),
      make(
        'delete',
        'delete',
        `OLD.${this.actor} is not null`,
        `
      ${record('OLD', `json_object('kind', 'delete', 'atomic', ${atomic('OLD')}, 'key', ${key('OLD')}, 'gen', mofu ->> '$.gens[0]') from mofu_rows where ${here('OLD')}`)}
      ${hide}${
        follow &&
        `
      update mofu_client set quiet = 2; ${follow} update mofu_client set quiet = 0;`
      }`,
      ),
      // It is deleted as the row it follows is.
      ...(this.parent ? [make('follow', 'delete', `OLD.${this.actor} is not null`, `${hide} ${follow}`, 2)] : []),
    ]
  }
}
