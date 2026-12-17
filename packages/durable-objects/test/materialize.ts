// A trial of what `@mofu-sync/aggregate` could be: rows that are worked out from other rows, kept as rows of a synced table that
// only the server writes. It is written with what an app's server is given and nothing else: `onChange`, the server's own writes,
// and Drizzle's queries. So devices, the protocol and the sync actor know nothing of it. They are sent rows.
//
// A change names the rows it may have touched, and each of those is asked for again, whole. Nothing is added to or taken from
// what was held: so an edit, a delete and a row that moves from one group to another are all one case.

import { and, eq, type InferInsertModel, type InferSelectModel } from 'drizzle-orm'
import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core'

type KeyOf<T extends SQLiteTable, K extends keyof InferSelectModel<T>> = Pick<InferSelectModel<T>, K>
type Visibility = { hiddenFrom?: string[]; visibleTo?: string[] }
/** What the app's server has, of which this asks for little. */
type Server = {
  db: { select(): any }
  insert(table: any, row: any, visibility?: Visibility): void
  update(table: any, key: any, values: any): void
  delete(table: any, key: any): void
  transaction(writes: () => void): void
}

export type Materialized<C> = {
  /** In `onChange`: the rows these changes touched are worked out again, and written where they differ. */
  onChange(changes: { changes: C[] }): void
  /** Every row worked out again, and those that should not be there deleted: after the rule changed, or where it was added to an actor that has rows. */
  rebuild(): void
}

/**
 * Keeps `into` as what `row` says of each key. `touched` says which keys a change may have made another: of a row that was updated
 * it is asked for the row as it is and as it was. `row` gives the columns that are not the key, or nothing where there is no row.
 * `all` says every key there should be, for `rebuild`.
 */
export function materialize<T extends SQLiteTable, K extends keyof InferSelectModel<T> & string, C extends { table: string; kind: string; row: any; was?: any }>(
  server: () => Server,
  of: {
    into: T
    key: K[]
    touched(change: { table: C['table']; row: any }, db: any): KeyOf<T, K>[]
    row(key: KeyOf<T, K>, db: any): Omit<InferInsertModel<T>, K> | undefined
    /** Whom a row is sent to, said as it is made. */
    visibility?(key: KeyOf<T, K>): Visibility
    all(db: any): KeyOf<T, K>[]
  },
): Materialized<C> {
  const columns = of.into as unknown as Record<string, SQLiteColumn>
  const where = (key: KeyOf<T, K>) => and(...of.key.map((k) => eq(columns[k]!, (key as any)[k])))
  const write = (key: KeyOf<T, K>) => {
    const { db, insert, update, delete: remove } = server()
    const now = of.row(key, db) as Record<string, unknown> | undefined
    const was = db.select().from(of.into).where(where(key)).get() as Record<string, unknown> | undefined
    if (!now) return was && remove(of.into, key)
    if (!was) return insert(of.into, { ...key, ...now }, of.visibility?.(key))
    const differs = Object.fromEntries(Object.entries(now).filter(([c, v]) => was[c] !== v))
    if (Object.keys(differs).length > 0) update(of.into, key, differs)
  }
  const each = (keys: KeyOf<T, K>[]) => {
    const seen = new Set<string>()
    for (const key of keys) {
      const k = JSON.stringify(of.key.map((c) => (key as any)[c]))
      if (!seen.has(k)) write(key)
      seen.add(k)
    }
  }
  return {
    onChange({ changes }) {
      const { db } = server()
      each(changes.flatMap((c) => [...of.touched({ table: c.table, row: c.row }, db), ...(c.kind === 'update' ? of.touched({ table: c.table, row: { ...c.row, ...c.was } }, db) : [])]))
    },
    rebuild() {
      const s = server()
      s.transaction(() => {
        const held = (s.db.select().from(of.into).all() as Record<string, unknown>[]).map((r) => Object.fromEntries(of.key.map((k) => [k, r[k]])) as KeyOf<T, K>)
        each([...of.all(s.db), ...held])
      })
    },
  }
}
