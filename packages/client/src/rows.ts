import { elements, elementsOf, entries, entriesOf } from '@mofu-sync/definition/merge'
import type { Change, Key, Operation, Value, Values } from '@mofu-sync/server'
import type { Table } from './table.ts'

/** The ranges of a partition that are held, in order: the arrivals after one version and through another. With no end it is the head, which grows. */
export type Ranges = [after: number, through: number | null][]
/** Ranges that touch or overlap are one. */
export function join(ranges: Ranges): Ranges {
  const out: Ranges = []
  for (const [after, through] of [...ranges].sort(([x], [y]) => x - y)) {
    const last = out.at(-1)
    if (!last || (last[1] !== null && after > last[1])) out.push([after, through])
    else if (last[1] !== null && (through === null || through > last[1])) last[1] = through
  }
  return out
}

/** Whether what is held reaches on from a place, one way or the other. At the beginning there is nothing before. */
export const reaches = (ranges: Ranges, place: Place): boolean =>
  'before' in place
    ? place.before === 0 || ranges.some(([after, through]) => after < place.before && (through === null || through >= place.before))
    : ranges.some(([after, through]) => after <= place.after && (through === null || through > place.after))
/** A version in a partition, and which way from it: the rows that arrived at it or before, or those that arrived after. */
export type Place = { before: number } | { after: number }

/** A row as a device has it. `versions` has the value columns written since the row arrived, `restarted` the generations of its columns. */
export type Row = { gens: string[]; arrival: number | null; versions: Record<string, number>; restarted: Record<string, number>; values: Values }

export const mapKey = (key: Key) => JSON.stringify(key)

/** A change the actor sent, made to the confirmed row. One that cannot be made says that the device is out of step. */
export function confirm(row: Row | null, c: Change, t: Pick<Table, 'merging' | 'join'>): Row | null {
  if (c.kind === 'insert') {
    if (row) throw new OutOfStep(`an insert of a row that is here: ${c.table} ${mapKey(c.key)}`)
    return { gens: [c.gen, ...(c.gens ?? [])], arrival: c.arrival, versions: { ...c.versions }, restarted: { ...c.restarted }, values: { ...c.values } }
  }
  if (!row?.gens.includes(c.gen)) throw new OutOfStep(`a change to a row that is not here: ${c.table} ${mapKey(c.key)}`)
  if (c.kind === 'delete') return null
  // What arrives of a document is merged into what is held, but where it begins again.
  const values = { ...row.values, ...c.values }
  for (const m of t.merging.keys()) if (m in c.values && c.restarted?.[m] === undefined) values[m] = t.join(m, row.values[m]!, c.values[m]!)
  return {
    gens: [...new Set([...row.gens, ...(c.gens ?? [])])], arrival: row.arrival, versions: { ...row.versions, ...c.versions },
    restarted: { ...row.restarted, ...c.restarted }, values,
  }
}
/** What was received does not follow on from what is here. The device gives up its cursor and connects again. */
export class OutOfStep extends Error {}

/** What a row was as the outbox goes by: its generations from a seq on, none where it was not there. */
export type Lives = { seq: number; gens: string[] }[]
const at = (lives: Lives | undefined, seq: number) => lives?.findLast((l) => l.seq < seq)?.gens ?? []

/**
 * What the app sees: the confirmed row with the app's own operations on it, in order, by the rule the actor applies them by
 * (website/content/docs/spec/(state)/device-state.md, "What the app sees"). How the actor resolves a value is not known
 * here: each is taken as written. `parents` has the lives of the rows it follows, or would: it goes when that one does.
 * A payload of an operation's is here the app's own document, whole.
 */
export function visible(confirmed: Row | null, ops: Operation[], t: Pick<Table, 'counters' | 'sets' | 'maps' | 'merging' | 'join' | 'placed' | 'parent' | 'parentOf'>, parents?: Map<string, { lives: Lives }>): { row: Row | null; lives: Lives } {
  let row = confirmed && structuredClone(confirmed)
  const lives: Lives = [{ seq: 0, gens: confirmed?.gens ?? [] }]
  const livesOf = (values: Values) => parents?.get(mapKey(t.parentOf(values)))?.lives
  /** The row it follows may have been deleted since it was last looked at. */
  const until = (seq: number) => {
    const ended = row && t.parent && livesOf(row.values)?.find((l) => l.gens.length === 0 && l.seq > lives.at(-1)!.seq && l.seq < seq)
    if (!ended) return
    row = null
    lives.push(ended)
  }
  for (const op of ops) {
    until(op.seq)
    if (op.kind === 'insert') {
      if (t.parent && !at(livesOf(op.values), op.seq).includes(op.parent!)) continue
      if (!row) {
        row = { gens: [op.gen], arrival: null, versions: {}, restarted: {}, values: { ...op.values } }
        lives.push({ seq: op.seq, gens: [op.gen] })
        continue
      }
      // A row stays where it was made, so this is no write to it, and is refused.
      if (t.placed.some((c) => c in op.values && op.values[c] !== row!.values[c])) continue
      if (!row.gens.includes(op.gen)) lives.push({ seq: op.seq, gens: (row.gens = [...row.gens, op.gen]) })
      // It was made knowing of no row, so of no generation of a column.
      for (const [c, v] of Object.entries(op.values)) if (row.restarted[c] === undefined) row.values[c] = t.counters.has(c) ? add(row.values[c]!, v) : t.sets.has(c) ? elements(row.values[c] as string, elementsOf(v) ?? [], []) : t.maps.has(c) ? entries(row.values[c] as string, Object.fromEntries(entriesOf(v) ?? []), []) : t.merging.has(c) ? t.join(c, row.values[c]!, v) : v
      continue
    }
    if (!row?.gens.includes(op.gen)) continue
    if (op.kind === 'delete') {
      row = null
      lives.push({ seq: op.seq, gens: [] })
      continue
    }
    for (const [c, w] of Object.entries(op.values ?? {})) if (row.restarted[c] === w.on) row.values[c] = w.value
    for (const [c, w] of Object.entries(op.amounts ?? {})) if (row.restarted[c] === w.on) row.values[c] = add(row.values[c]!, w.amount)
    for (const [c, w] of Object.entries(op.elements ?? {})) if (row.restarted[c] === w.on) row.values[c] = elements(row.values[c] as string, w.added, w.removed)
    for (const [c, w] of Object.entries(op.entries ?? {})) if (row.restarted[c] === w.on) row.values[c] = entries(row.values[c] as string, w.set, w.removed)
    for (const [c, w] of Object.entries(op.payloads ?? {})) if (row.restarted[c] === w.on && w.payload !== undefined) row.values[c] = t.join(c, row.values[c]!, w.payload)
  }
  until(Infinity)
  return { row, lives }
}
const add = (was: Value, amount: Value) => (was as number) + (amount as number)
