import type { Change, Key, Operation, Value, Values } from '@mofu-sync/server'

/** A row as a device has it. `versions` has the value columns written since the row arrived, `restarted` the generations of its columns. */
export type Row = { gens: string[]; arrival: number | null; versions: Record<string, number>; restarted: Record<string, number>; values: Values }

export const mapKey = (key: Key) => JSON.stringify(key)

/** A change the actor sent, made to the confirmed row. One that cannot be made says that the device is out of step. */
export function confirm(row: Row | null, c: Change): Row | null {
  if (c.kind === 'insert') {
    if (row) throw new OutOfStep(`an insert of a row that is here: ${c.table} ${mapKey(c.key)}`)
    return { gens: [c.gen, ...(c.gens ?? [])], arrival: c.arrival, versions: { ...c.versions }, restarted: { ...c.restarted }, values: { ...c.values } }
  }
  if (!row?.gens.includes(c.gen)) throw new OutOfStep(`a change to a row that is not here: ${c.table} ${mapKey(c.key)}`)
  if (c.kind === 'delete') return null
  return {
    gens: [...row.gens, ...(c.gens ?? [])], arrival: row.arrival, versions: { ...row.versions, ...c.versions },
    restarted: { ...row.restarted, ...c.restarted }, values: { ...row.values, ...c.values },
  }
}
/** What was received does not follow on from what is here. The device gives up its cursor and connects again. */
export class OutOfStep extends Error {}

/**
 * What the app sees: the confirmed row with the app's own operations on it, in order, by the rule the actor applies them by
 * (website/content/docs/spec/(state)/device-state.md, "What the app sees"). How the actor resolves a value is not known
 * here: each is taken as written.
 */
export function visible(confirmed: Row | null, ops: Operation[], counters: Set<string>): Row | null {
  let row = confirmed && structuredClone(confirmed)
  for (const op of ops) {
    if (op.kind === 'insert') {
      if (!row) {
        row = { gens: [op.gen], arrival: null, versions: {}, restarted: {}, values: { ...op.values } }
        continue
      }
      if (!row.gens.includes(op.gen)) row.gens.push(op.gen)
      // It was made knowing of no row, so of no generation of a column.
      for (const [c, v] of Object.entries(op.values)) if (row.restarted[c] === undefined) row.values[c] = counters.has(c) ? add(row.values[c]!, v) : v
      continue
    }
    if (!row?.gens.includes(op.gen)) continue
    if (op.kind === 'delete') {
      row = null
      continue
    }
    for (const [c, w] of Object.entries(op.values ?? {})) if (row.restarted[c] === w.on) row.values[c] = w.value
    for (const [c, w] of Object.entries(op.amounts ?? {})) if (row.restarted[c] === w.on) row.values[c] = add(row.values[c]!, w.amount)
  }
  return row
}
const add = (was: Value, amount: Value) => (was as number) + (amount as number)
