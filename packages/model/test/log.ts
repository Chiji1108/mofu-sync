import { Actor, type Change, type Column, type Entry } from '../src/model.ts'

/**
 * The actor as it was before its rows and tombstones said what had changed: it keeps every entry, and works out from
 * them what a device has missed. It is here to be compared with, and is part of no design.
 */
export class LoggingActor extends Actor {
  every: Entry[] = []

  protected override record(e: Entry) {
    if (e.version > e.after) this.every.push(e)
    super.record(e)
  }

  /** What an identity's rows have come to since a version: the entries say which rows changed, and the rows what they hold now. */
  protected loggedSince(cursor: number, identity: number): Change[] {
    const see = this.visible(identity)
    const byRow = new Map<string, Change[]>()
    // Whom a change excludes is of the life it was made on: the row under the key now may be another.
    for (const e of this.every) {
      if (e.version <= cursor) continue
      for (const c of e.changes) if (see(c)) byRow.set(`${c.change.table}/${c.change.key}`, [...(byRow.get(`${c.change.table}/${c.change.key}`) ?? []), c.change])
    }
    const out: Change[] = []
    for (const changes of byRow.values()) {
      const first = changes[0]!
      const at = { table: first.table, key: first.key }
      const held = this.db[first.table].get(first.key)
      const now = held && see(held) ? held : undefined
      // The life this identity had at the cursor, if it had one: the first change since is then not an insert.
      const before = first.kind === 'insert' ? undefined : first.gen
      const lives = now !== undefined && now.gens[0] === before
      if (before !== undefined && !lives) out.push({ ...at, gen: before, kind: 'delete' })
      if (now && !lives) out.push({ ...at, gen: now.gens[0]!, kind: 'insert', row: sent(now) })
      if (!now || !lives) continue
      const update = { ...at, gen: now.gens[0]!, kind: 'update' as const }
      const written = new Set<Column>()
      for (const c of changes) {
        if (c.kind !== 'update') continue
        if (c.coalesced !== undefined) out.push({ ...update, coalesced: c.coalesced })
        for (const col of ['a', 'b', 'n', 's', 'm', 'doc'] as const) if (c[col] !== undefined) written.add(col)
      }
      for (const col of written) {
        const gen = now.restarted[col]
        out.push({ ...update, [col]: structuredClone(now[col]), ...(gen !== undefined && gen > cursor && { restarted: { col, gen } }) })
      }
    }
    return out
  }
}
const sent = (r: NonNullable<Extract<Change, { kind: 'insert' }>['row']>) => ({ ...structuredClone(r), visibility: { type: 'all' as const }, edited: {}, wrote: { columns: {}, gens: [] } })
