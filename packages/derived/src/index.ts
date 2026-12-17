// Rows worked out from other rows of a sync actor, and kept as rows of a synced table that only the server writes: how many of
// each reaction a message has, how many messages someone has not read. A trial, and not yet a part of what Mofu promises.
//
// It is written with what an app's server is given and nothing else: `onChange`, the server's own writes, and Drizzle's queries.
// Devices, the protocol and the sync actor know nothing of it. They are sent rows.
//
// There are three ways to say such a row, and each is over the one after it:
//   aggregate    one table, grouped by some of its columns. Everything else follows from that.
//   materialize  any query of Drizzle's for the row of a key, and which keys a change of each table touches.
//   onChange     whatever the app writes itself.
// A change names the keys it may have touched, and each of those is asked for again, whole. Nothing is added to or taken from
// what was held, unless the app says how for a row that was added: so an edit, a delete and a row that moves from one group to
// another are all one case.

import { and, asc, Column, count, eq, getTableColumns, is, lte, sql, type InferInsertModel, type SQL } from 'drizzle-orm'
import { getTableConfig, type SQLiteColumn, type SQLiteTable } from 'drizzle-orm/sqlite-core'
import type { Defined, Schema } from '@mofu-sync/drizzle'
import { isVisibleToEveryone, NotApplied, visibility, type Db, type Mofu, type Row, type RowChange, type Visibility } from '@mofu-sync/durable-objects'

type Values = Record<string, unknown>
type ColumnsOf<T extends SQLiteTable> = T['_']['columns']
type Synced<S extends Schema, K extends keyof S> = S[K] & SQLiteTable
/** The row of a table of the schema, by the name the schema has for it. */
type RowOf<S extends Schema, P extends keyof S> = S[P] extends SQLiteTable ? Row<S[P]> : never

/** One table kept as what is worked out for each of its keys. */
type Rule = {
  into: SQLiteTable
  /**
   * Where a change touches more rows than one: the columns that name them together, as a group, and the rows there should be of one.
   * Those held of it that are not among them are deleted. `touched` then says groups, and `row` and `all` are not asked.
   */
  scope?: string[]
  within?(scope: Values, db: unknown): Values[]
  /** The keys a row of a table is counted in. */
  touched(table: string, row: Values, db: unknown): Values[]
  row(key: Values, db: unknown): Values | undefined
  /** For a row that was added: what the held row becomes, where that can be said without asking for all of it. */
  added?(table: string, key: Values, held: Values, row: Values, db: unknown): Values | undefined
  visibility(key: Values): Visibility | undefined
  all(db: unknown): Values[]
  /** Every row there should be, where one query says them all: all of it is then worked out again in one reading. */
  rows?(db: unknown): Values[]
}

/** `sentTo` where the row is as it would be worked out, and is sent to others than the rule says now. */
export type Differing = { table: string; key: Values; held: Values | undefined; now: Values | undefined; sentTo?: { held: Visibility | undefined; now: Visibility | undefined } }
export type Options = {
  /**
   * Told of a row that was worked out and that the actor did not write, for the rows as they are: with no room left beside its
   * parent's other rows, too large, or of a parent that is not there. The rows it is worked out of stand; what was held of it is
   * deleted, so that no row held is another than its rule says; and `check` reports it. Left out, it is logged.
   */
  notWritten?: (row: { table: string; key: Values; reason: string }) => void
}
export type Derived<S extends Schema, K extends keyof S> = {
  /** The tables the rules keep their rows in: `writers: [kept]` of the actor has it make sure that `write` says `'server'` of each. */
  tables: SQLiteTable[]
  /** In `onChange`: the rows these changes touched are worked out again, and written where they differ. */
  onChange(changes: { late: boolean; changes: RowChange<S, K>[] }, mofu: Mofu<S, K>): void
  /**
   * Every row worked out again, and those that should not be there deleted: after a rule changed, or where one was added to an
   * actor that has rows. A thousand keys to a transaction. How many rows were written. A row that is sent to others than its rule
   * says now is deleted and made again, since whom a row is sent to is said where it is made: of a table that has no parent.
   */
  rebuild(mofu: Mofu<S, K>): number
  /** The rows that are not what they would be worked out as now, or are sent to others. For a test: a table left out of `touched` shows here. */
  check(mofu: Mofu<S, K>): Differing[]
}

type Builders<S extends Schema, K extends keyof S> = {
  /**
   * Rows of `from`, grouped: `groupBy` says each column of the key of `into` by the column of `from` it holds, and `values` each other
   * column by what is worked out of the group, as `count()`. A group with no rows has no row. `where` says which rows are counted at all.
   *
   * `first` takes columns from one row of the group: the first in the order of `orderBy`, which is said with `asc` and `desc`, and
   * where that says two rows alike, the one whose key is first. So the last message of a channel, and who has the most points.
   * It is one row read, where the table has an index on the columns of `groupBy`, then those of `orderBy` in their order, then its key:
   * `(track, ms, id)`. With none, every row of the group is read for it at each change.
   *
   * Where `from` has a parent, `into` has the same one: its rows are deleted with it and sent to whoever is sent it. Otherwise
   * only rows that everyone is sent are counted, so that nobody learns of one they are not sent; `hidden: 'counted'` says otherwise.
   */
  aggregate<F extends Synced<S, K>, T extends Synced<S, K>>(of: {
    from: F
    into: T
    groupBy: { [P in keyof Row<T>]?: ColumnsOf<F>[keyof ColumnsOf<F>] }
    values?: { [P in keyof Row<T>]?: SQL<Row<T>[P]> }
    first?: { orderBy: (SQL | ColumnsOf<F>[keyof ColumnsOf<F>])[]; columns: { [P in keyof Row<T>]?: SQL<Row<T>[P]> | Extract<ColumnsOf<F>[keyof ColumnsOf<F>], { _: { data: NonNullable<Row<T>[P]> } }> } }
    where?: SQL
    hidden?: 'counted' | 'left out'
  }): Rule
  /**
   * A trial of a trial. The first `limit` rows of each group of `from`, in the order of `orderBy`, each kept as a row of its own:
   * the last three messages of a channel, the hundred with the most points. The key of `into` is the columns of `groupBy` and those
   * that hold the key of `from`, so a row is the row it is of, and no place is kept: one that comes among them is one row made and
   * one deleted, whatever its place. A device puts them in order by the columns it is sent. A column of the key of `from` that
   * the rows are grouped by is said in `groupBy` alone.
   */
  top<F extends Synced<S, K>, T extends Synced<S, K>>(of: {
    from: F
    into: T
    groupBy: { [P in keyof Row<T>]?: ColumnsOf<F>[keyof ColumnsOf<F>] }
    orderBy: (SQL | ColumnsOf<F>[keyof ColumnsOf<F>])[]
    limit: number
    columns: { [P in keyof Row<T>]?: SQL<Row<T>[P]> | Extract<ColumnsOf<F>[keyof ColumnsOf<F>], { _: { data: NonNullable<Row<T>[P]> } }> }
    where?: SQL
    hidden?: 'counted' | 'left out'
  }): Rule
  /**
   * `row` says the row of a key, with any query, or nothing where there is none. `touched` says, for each table it reads, the keys a
   * row of that table is counted in: of a row that was updated it is asked for the row as it is and as it was. `all` says every
   * key there should be. `visibility` says whom a row is for, since nothing can be read out of a query: `'everyone'`, or of each key.
   * `added` may say, for a row that was added, what the held row becomes, and nothing where it must be worked out whole. It is
   * asked only in the transaction that added the row: of a change told late, the key is worked out whole.
   */
  materialize<T extends Synced<S, K>, KK extends Partial<Row<T>>>(of: {
    into: T
    touched: { [P in K]?: (row: RowOf<S, P>, db: Db<S, K>) => KK[] }
    row(key: KK, db: Db<S, K>): Omit<InferInsertModel<T>, keyof KK> | undefined
    added?: { [P in K]?: (key: KK, held: Row<T>, row: RowOf<S, P>, db: Db<S, K>) => Partial<Row<T>> | undefined }
    visibility: 'everyone' | ((key: KK) => Visibility)
    all(db: Db<S, K>): KK[]
  }): Rule
}

const fail = (what: string): never => {
  throw new Error(what)
}
const nameOf = (table: SQLiteTable) => getTableConfig(table).name
const parentOf = (table: SQLiteTable) => (table as unknown as { [said]?: { parent?: { table: SQLiteTable } } })[said]?.parent?.table
const said = Symbol.for('mofu:sync')
/** The key of a table, by the names the app has for its columns. */
const keyOf = (table: SQLiteTable) => {
  const { primaryKeys, columns } = getTableConfig(table)
  const key = new Set(primaryKeys[0]?.columns ?? columns.filter((c) => c.primary))
  return Object.entries(getTableColumns(table)).filter(([, c]) => key.has(c as SQLiteColumn)).map(([property]) => property)
}
/** What is deleted with its parent is deleted without a word: so what is worked out of it is that parent's too, and is deleted with it. */
const follows = (into: SQLiteTable, read: SQLiteTable) => {
  const parent = parentOf(read)
  if (parent && parentOf(into) !== parent) fail(`"${nameOf(into)}" is worked out of "${nameOf(read)}", whose rows are deleted with their parent and nothing is told of it: so it has the same parent, "${nameOf(parent)}"`)
}

/**
 * The rows an actor works out of its others. `rules` says them, apart from any actor; `onChange` of what comes back is the
 * actor's `onChange`, or is called by it. Each table they are kept in is one that `write` says `'server'` of.
 */
export function derived<S extends Schema, K extends keyof S>(definition: Defined<S, K>, rules: (d: Builders<S, K>) => Rule[], options: Options = {}): Derived<S, K> {
  const notWritten = options.notWritten ?? ((row) => console.warn(`a row of "${row.table}" worked out as ${JSON.stringify(row.key)} is not written: ${row.reason}`))
  const properties = new Map(Object.entries(definition.schema).map(([property, table]) => [table as SQLiteTable, property]))
  const propertyOf = (table: SQLiteTable) => properties.get(table) ?? fail(`"${nameOf(table)}" is not a table of this definition`)
  type Writes = { insert(table: SQLiteTable, row: Values, visibility?: Visibility): void; update(table: SQLiteTable, key: Values, values: Values): void; delete(table: SQLiteTable, key: Values): void }
  type Server = Writes & { db: { select(columns?: Values): any }; transaction(writes: () => void): void }
  /**
   * The writes of an actor, where one it does not make for the rows as they are is told and passed over: a row with no room left
   * beside its parent's others, too large, or of a parent that is not there. It would not be made another time either, and to throw
   * for it would keep `onChange` from every change after it. One it does not make whatever the rows is a mistake in a rule, and is
   * thrown: `onChange` is told again once it is mended.
   */
  type Careful = Server & { plain: Server }
  const careful = (s: Server): Careful => {
    const attempt = (table: SQLiteTable, key: Values, write: () => void) => {
      try {
        write()
      } catch (e) {
        if (!(e instanceof NotApplied) || e.cause === 'mistake') throw e
        notWritten({ table: nameOf(table), key: Object.fromEntries(keyOf(table).map((c) => [c, key[c]])), reason: e.reason ?? e.result })
        throw passed
      }
    }
    return { plain: s, db: s.db, transaction: (writes) => s.transaction(writes), insert: (t, row, v) => attempt(t, row, () => s.insert(t, row, v)), update: (t, key, values) => attempt(t, key, () => s.update(t, key, values)), delete: (t, key) => attempt(t, key, () => s.delete(t, key)) }
  }
  /** Thrown for a write that was told and passed over, and caught where the row was to be written. */
  const passed = Symbol('passed')

  /** What `aggregate` and `top` share: the rows of a table that are counted, by group, and the first of each in an order. */
  const grouping = (of: { from: SQLiteTable; into: SQLiteTable; groupBy: object; where?: SQL; hidden?: 'counted' | 'left out' }, orderBy?: (SQL | SQLiteColumn)[]) => {
    const from = propertyOf(of.from)
    const by = Object.entries(of.groupBy) as [string, SQLiteColumn][]
    const columns = Object.entries(getTableColumns(of.from) as Record<string, SQLiteColumn>)
    /** The name the app has for a column of `from`. */
    const read = by.map(([into, column]) => [into, columns.find(([, c]) => c === column)?.[0] ?? fail(`the rows of "${nameOf(of.into)}": "${into}" is grouped by a column that is not of "${nameOf(of.from)}"`)] as const)
    for (const [into, column] of by) if (!column.notNull) fail(`the rows of "${nameOf(of.into)}": "${into}" is grouped by a column that may hold nothing, and a key holds something`)
    follows(of.into, of.from)
    const hidden = of.hidden ?? (parentOf(of.from) ? 'counted' : 'left out')
    const counted = and(of.where, hidden === 'left out' ? isVisibleToEveryone(of.from) : undefined)
    const within = (k: Values) => and(...by.map(([into, column]) => eq(column, k[into])), counted)
    const groups = Object.fromEntries(by)
    const grouped = by.map(([, c]) => c)
    /** The order said, and then of the key: two rows are never alike in it. */
    const order = [...(orderBy ?? []), ...keyOf(of.from).map((c) => asc((getTableColumns(of.from) as Record<string, SQLiteColumn>)[c]!))]
    return {
      by, counted, within, groups, grouped,
      touched: (table: string, row: Values) => (table === from ? [Object.fromEntries(read.map(([into, property]) => [into, row[property]]))] : []),
      /** The first rows of one group. */
      first: (db: Server['db'], k: Values, selected: Values, n: number) => db.select(selected).from(of.from).where(within(k)).orderBy(...order).limit(n).all() as Values[],
      /** The first rows of every group, in one reading. */
      firsts: (db: Server['db'], selected: Values, n: number): Values[] => {
        // What is not a column is asked for under a name that is no column's.
        const free = (name: string, taken: (name: string) => boolean) => {
          while (taken(name)) name += '_'
          return name
        }
        const column = (name: string) => columns.some(([, c]) => c.name === name)
        const named = Object.fromEntries(Object.entries({ ...groups, ...selected }).map(([name, v]) => [name, is(v, Column) ? v : (v as SQL).as(free(name, column))]))
        const place = free('place', (name) => name in named || column(name))
        const placed = db.select({ ...named, [place]: sql<number>`row_number() over (partition by ${sql.join(grouped, sql`, `)} order by ${sql.join(order, sql`, `)})`.as(place) }).from(of.from).where(counted).as('placed')
        return (db.select().from(placed).where(lte(placed[place], n)).all() as Values[]).map(({ [place]: _, ...row }) => row)
      },
    }
  }

  const builders: Builders<S, K> = {
    aggregate(of) {
      const key = keyOf(of.into)
      const g = grouping(of, of.first?.orderBy)
      if (key.length !== g.by.length || key.some((k) => !(k in of.groupBy))) fail(`the rows of "${nameOf(of.into)}": \`groupBy\` says the columns of its key, ${key.join(', ')}, and no others`)
      const said = { ...of.values, ...of.first?.columns }
      if (Object.keys(of.values ?? {}).length + Object.keys(of.first?.columns ?? {}).length > Object.keys(said).length) fail(`the rows of "${nameOf(of.into)}": a column is said in \`values\` and in \`first\``)
      if (Object.keys(said).some((v) => key.includes(v))) fail(`the rows of "${nameOf(of.into)}": a column of the key is said in \`groupBy\``)
      const values = of.values && Object.keys(of.values).length > 0 ? of.values : undefined
      const firstOf = (k: Values, db: Server['db']) => of.first && (g.first(db, k, of.first.columns, 1)[0] as Values | undefined)
      return {
        into: of.into,
        touched: g.touched,
        row: (k, db) => {
          // The first row of a group says that there is one: nothing is counted where nothing is asked of all of them.
          if (!values) return firstOf(k, db as Server['db'])
          const all = (db as Server['db']).select({ values, rows: count() }).from(of.from).where(g.within(k)).get() as { rows: number; values: Values }
          return all.rows > 0 ? { ...all.values, ...firstOf(k, db as Server['db']) } : undefined
        },
        visibility: () => undefined,
        all: (db) => (db as Server['db']).select(g.groups).from(of.from).where(g.counted).groupBy(...g.grouped).all(),
        rows: (db) => {
          const rows = (db as Server['db']).select({ ...g.groups, ...of.values }).from(of.from).where(g.counted).groupBy(...g.grouped).all() as Values[]
          if (!of.first) return rows
          const group = (row: Values) => JSON.stringify(key.map((c) => row[c]))
          const first = new Map(g.firsts(db as Server['db'], of.first.columns, 1).map((row) => [group(row), row]))
          return rows.map((row) => ({ ...row, ...first.get(group(row)) }))
        },
      }
    },
    top(of) {
      const g = grouping(of, of.orderBy)
      const key = keyOf(of.into)
      const columns = getTableColumns(of.from) as Record<string, SQLiteColumn>
      const scope = g.by.map(([into]) => into)
      if (Object.keys(of.columns).some((c) => scope.includes(c))) fail(`the rows of "${nameOf(of.into)}": a column of \`groupBy\` is not said in \`columns\` too`)
      /** The column of `into` that holds each column of the key of `from`: said in `groupBy`, where the rows are grouped by it, or in `columns`. */
      const of_ = keyOf(of.from).map((c) => [...g.by, ...Object.entries(of.columns)].find(([, v]) => v === columns[c])?.[0])
      const named = new Set([...scope, ...of_])
      if (of_.includes(undefined) || key.length !== named.size || key.some((k) => !named.has(k))) fail(`the rows of "${nameOf(of.into)}": its key is the columns of \`groupBy\` and those that hold the key of "${nameOf(of.from)}", each once`)
      if (!Number.isInteger(of.limit) || of.limit < 1) fail(`the rows of "${nameOf(of.into)}": \`limit\` is a whole number, 1 or more`)
      return {
        into: of.into,
        scope,
        touched: g.touched,
        within: (k, db) => g.first(db as Server['db'], k, { ...g.groups, ...of.columns }, of.limit),
        row: () => undefined,
        visibility: () => undefined,
        all: () => [],
        rows: (db) => g.firsts(db as Server['db'], of.columns, of.limit),
      }
    },
    materialize(of) {
      const touched = of.touched as Record<string, ((row: Values, db: unknown) => Values[]) | undefined>
      const added = (of.added ?? {}) as Record<string, ((key: Values, held: Values, row: Values, db: unknown) => Values | undefined) | undefined>
      const key = keyOf(of.into)
      for (const [table, property] of properties) if (touched[property]) follows(of.into, table)
      const keyed = (keys: Values[]) => {
        for (const k of keys) if (Object.keys(k).length !== key.length || key.some((c) => !(c in k))) fail(`the rows of "${nameOf(of.into)}": a key is ${key.join(', ')}, and ${JSON.stringify(k)} was given`)
        return keys
      }
      const { visibility } = of
      return {
        into: of.into,
        touched: (table, row, db) => keyed(touched[table]?.(row, db) ?? []),
        row: (k, db) => of.row(k as never, db as Db<S, K>) as Values | undefined,
        added: of.added && ((table, k, held, row, db) => added[table]?.(k, held, row, db)),
        visibility: (k) => (visibility === 'everyone' ? undefined : visibility(k as never)),
        all: (db) => keyed(of.all(db as Db<S, K>) as Values[]),
      }
    },
  }
  const all = rules(builders)
  if (new Set(all.map((r) => r.into)).size < all.length) fail('two rules keep their rows in one table')
  // A row that is kept is deleted where its group has no rows, or where it cannot be written: nothing of the app's own is deleted with it.
  for (const table of properties.keys()) {
    const parent = parentOf(table)
    if (parent && all.some((r) => r.into === parent) && !all.some((r) => r.into === table)) fail(`"${nameOf(table)}" has "${nameOf(parent)}" as its parent, whose rows are worked out and deleted as they are no longer so: only what is worked out has such a parent`)
  }

  const held = (rule: Rule, key: Values, db: Server['db']) => {
    const columns = getTableColumns(rule.into) as Record<string, SQLiteColumn>
    return db.select().from(rule.into).where(and(...Object.entries(key).map(([c, v]) => eq(columns[c]!, v)))).get() as Values | undefined
  }
  /** Values of SQLite's are compared as they are, and what a column makes of one, as a date or a document, by what it holds. */
  const same = (a: unknown, b: unknown) => a === b || (typeof a === 'object' && typeof b === 'object' && a !== null && b !== null && JSON.stringify(a) === JSON.stringify(b))
  const differing = (now: Values, was: Values) => Object.fromEntries(Object.entries(now).filter(([c, v]) => !same(was[c], v)))
  /** Whom a row is sent to, in one form: everyone, or the names in order. */
  const audience = (v: Visibility | undefined) => (v?.visibleTo ? `to ${JSON.stringify([...v.visibleTo].sort())}` : v?.hiddenFrom?.length ? `but ${JSON.stringify([...v.hiddenFrom].sort())}` : '')
  /** Writes the row of a key where it is another than is held, or made again where it is sent to others. Whether it wrote. */
  const write = (s: Careful, rule: Rule, key: Values, now: Values | undefined, was: Values | undefined, again = false): boolean => {
    try {
      return put(s, rule, key, now, was, again)
    } catch (e) {
      if (e !== passed) throw e
      // What was held is not what the rule says now, and what it says cannot be written: no row, then, and not the row of before.
      if (was && held(rule, key, s.db)) s.plain.delete(rule.into, key)
      return false
    }
  }
  const put = (s: Server, rule: Rule, key: Values, now: Values | undefined, was: Values | undefined, again: boolean): boolean => {
    if (!now) return was ? (s.delete(rule.into, key), true) : false
    if (was && again) return s.delete(rule.into, key), s.insert(rule.into, { ...key, ...now }, rule.visibility(key)), true
    if (!was) return s.insert(rule.into, { ...key, ...now }, rule.visibility(key)), true
    const differs = differing(now, was)
    if (Object.keys(differs).length === 0) return false
    return s.update(rule.into, key, differs), true
  }
  const id = (rule: Rule, key: Values) => JSON.stringify(keyOf(rule.into).map((c) => key[c]))
  /** What a change touched: a key, or a group of them. */
  const touchedId = (rule: Rule, key: Values) => JSON.stringify((rule.scope ?? keyOf(rule.into)).map((c) => key[c]))
  /** Every key there is or should be, with the row that is held of it and the row it is worked out as now. */
  function* every(rule: Rule, db: Server['db']): Generator<{ key: Values; was: Values | undefined; now: Values | undefined; sent?: Visibility }> {
    const key = keyOf(rule.into)
    const keyed = (row: Values) => Object.fromEntries(key.map((c) => [c, row[c]]))
    const held = db.select({ row: rule.into, sent: visibility(rule.into) }).from(rule.into).all() as { row: Values; sent: Visibility | undefined }[]
    const was = new Map(held.map(({ row }) => [id(rule, row), row]))
    const sent = new Map(held.map(({ row, sent }) => [id(rule, row), sent]))
    const seen = new Set<string>()
    for (const row of rule.rows?.(db) ?? rule.all(db)) {
      const k = id(rule, row)
      if (seen.has(k)) continue
      seen.add(k)
      yield { key: keyed(row), was: was.get(k), now: rule.rows ? row : rule.row(keyed(row), db), sent: sent.get(k) }
    }
    for (const [k, row] of was) if (!seen.has(k)) yield { key: keyed(row), was: row, now: rule.rows ? undefined : rule.row(keyed(row), db) }
  }
  /** Whether a held row is sent to others than its rule says now. Of a row that has a parent, the parent says it too, and it is left. */
  const moved = (rule: Rule, key: Values, sent: Visibility | undefined) => !parentOf(rule.into) && audience(sent) !== audience(rule.visibility(key))
  const valuesOf = (rule: Rule, now: Values | undefined) => now && Object.fromEntries(Object.entries(now).filter(([c]) => !keyOf(rule.into).includes(c)))

  return {
    tables: all.map((r) => r.into),
    onChange({ changes, late }, mofu) {
      const s = careful(mofu as unknown as Server)
      const { db } = s
      for (const rule of all) {
        /** Each key touched, with the one row that was added to it where nothing else touched it. */
        const touches = new Map<string, { key: Values; added?: { table: string; row: Values }; whole: boolean }>()
        for (const c of changes as unknown as { table: string; kind: string; row: Values; was?: Values }[]) {
          const rows = c.kind === 'update' ? [c.row, { ...c.row, ...c.was }] : [c.row]
          for (const row of rows) for (const key of rule.touched(c.table, row, db)) {
            const k = touchedId(rule, key)
            const before = touches.get(k)
            touches.set(k, before ? { key, whole: true } : { key, whole: late || c.kind !== 'insert' || !rule.added, added: { table: c.table, row } })
          }
        }
        for (const { key, added, whole } of touches.values()) {
          if (rule.within) {
            const columns = getTableColumns(rule.into) as Record<string, SQLiteColumn>
            const was = new Map((db.select().from(rule.into).where(and(...rule.scope!.map((c) => eq(columns[c]!, key[c])))).all() as Values[]).map((row) => [id(rule, row), row]))
            const keyed = (row: Values) => Object.fromEntries(keyOf(rule.into).map((c) => [c, row[c]]))
            const now = rule.within(key, db)
            const stays = new Set(now.map((row) => id(rule, row)))
            // Those that are no longer among them first: a row is never held beside the one that took its place, which a parent
            // that has no room for one more would refuse.
            for (const [k, row] of was) if (!stays.has(k)) write(s, rule, keyed(row), undefined, row)
            for (const row of now) write(s, rule, keyed(row), valuesOf(rule, row), was.get(id(rule, row)))
            continue
          }
          const was = held(rule, key, db)
          const quick = !whole && was && added ? rule.added!(added.table, key, was, added.row, db) : undefined
          write(s, rule, key, quick ? { ...was, ...quick } : rule.row(key, db), was)
        }
      }
    },
    rebuild(mofu) {
      const s = careful(mofu as unknown as Server)
      let written = 0
      for (const rule of all) {
        const differ = [...every(rule, s.db)].map((e) => ({ ...e, again: !!e.was && !!e.now && moved(rule, e.key, e.sent) })).filter(({ was, now, again }) => (was && now ? again || Object.keys(differing(valuesOf(rule, now)!, was)).length > 0 : was || now))
        // What is deleted first, so that a parent has room for what is made.
        differ.sort((a, b) => Number(!!a.now) - Number(!!b.now))
        for (let from = 0; from < differ.length; from += 1000) {
          s.transaction(() => {
            for (const { key, was, now, again } of differ.slice(from, from + 1000)) if (write(s, rule, key, valuesOf(rule, now), was, again)) written++
          })
        }
      }
      return written
    },
    check(mofu) {
      const { db } = mofu as unknown as Server
      return all.flatMap((rule) => [...every(rule, db)].flatMap(({ key, was, now, sent }) => {
        const same = was && now ? Object.keys(differing(valuesOf(rule, now)!, was)).length === 0 : !was && !now
        if (same && was && moved(rule, key, sent)) return [{ table: nameOf(rule.into), key, held: was, now: valuesOf(rule, now), sentTo: { held: sent, now: rule.visibility(key) } }]
        return same ? [] : [{ table: nameOf(rule.into), key, held: was, now: valuesOf(rule, now) }]
      }))
    },
  }
}
