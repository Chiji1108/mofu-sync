// Test vectors: a history of steps and the state every party must end in,
// written so that an implementation in any language can be given the steps
// and compared. The fixed tests of the model write them (test/converge.test.ts).

import type { ColumnGenerations, Db, Entries, Rows, Value, Visibility } from './model.ts'
import { World, type Step } from './world.ts'

type RowOut = { key: string; a: Value; b: Value; n: number; s: number[]; /** Its map, where it holds a key. */ map?: Entries; doc: number[]; partition?: string; parent?: string; visibility?: Visibility; restarted?: ColumnGenerations }
type Tables = { t?: RowOut[]; m?: RowOut[]; c?: RowOut[] }

export type Expect = {
  actor: { version: number } & Tables
  devices: {
    confirmed: Tables
    sees: Tables
    outbox: number
    told: { seq: number; outcome: string }[]
    handedBack: number
    incompatible?: true
    /** It found that the actor applied a batch it never sent, and syncs nothing. */
    unconfirmed?: true
    /** What it knows of the others as present, and the broadcasts it heard, in the order heard. Neither is kept in the database. */
    present?: { identity: number; speaker: number; value: number }[]
    heard?: { identity: number | null; event: number }[]
  }[]
}
export type Vector = { name: string; devices: number; steps: Step[]; expect: Expect }

const sorted = (xs: number[]) => [...xs].sort((x, y) => x - y)
const rows = (held: Rows): RowOut[] =>
  [...held]
    .sort(([x], [y]) => (x < y ? -1 : 1))
    .map(([key, r]) => ({
      key,
      a: r.a.value,
      b: r.b.value,
      n: r.n,
      s: sorted(r.s),
      ...(Object.keys(r.m).length > 0 && { map: r.m }),
      doc: sorted(r.doc),
      ...(r.partition !== undefined && { partition: r.partition }),
      ...(r.parent && { parent: r.parent.key }),
      ...(r.visibility.type !== 'all' && { visibility: r.visibility }),
      ...(Object.keys(r.restarted).length > 0 && { restarted: r.restarted }),
    }))
/** A table with no rows is left out. */
const tables = (db: Db): Tables => {
  const out: Tables = {}
  for (const t of ['t', 'm', 'c'] as const) if (db[t].size > 0) out[t] = rows(db[t])
  return out
}

/** A socket's number is the actor's own, so a presence is told by whose it is and who it speaks for. */
const present = (others: Record<string, { identity: number; value: number }>) =>
  Object.entries(others)
    .map(([k, p]) => ({ identity: p.identity, speaker: Number(k.split(':')[1]), value: p.value }))
    .sort((x, y) => x.identity - y.identity || x.speaker - y.speaker || x.value - y.value)

/** What a world holds, as a vector says it. */
export const expectOf = (w: World): Expect => ({
  actor: { version: w.actor.version, ...tables(w.actor.db) },
  devices: w.devices.map((dev) => ({
    confirmed: tables(dev.confirmed),
    sees: tables(dev.visible()),
    outbox: dev.outbox.length,
    told: dev.told.map(([seq, outcome]) => ({ seq, outcome })),
    handedBack: dev.discarded.length,
    ...(dev.incompatible && { incompatible: true as const }),
    ...(dev.unconfirmed && { unconfirmed: true as const }),
    ...(Object.keys(dev.others).length > 0 && { present: present(dev.others) }),
    ...(dev.heard.length > 0 && { heard: dev.heard }),
  })),
})

/** What is told downstream is no part of the protocol, and no vector holds it. */
const downstream: Step['do'][] = ['deliverDownstream', 'read', 'tellAgain']
export const vectorOf = (name: string, w: World): Vector => ({ name, devices: w.devices.length, steps: w.history.filter((s) => !downstream.includes(s.do)), expect: expectOf(w) })

/** A vector's steps given to a world made anew. */
export const replay = (v: Pick<Vector, 'devices' | 'steps'>): World => {
  const w = new World(v.devices)
  for (const s of v.steps) w.step(s)
  return w
}

export const fileOf = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') + '.json'
const flat = (x: unknown): boolean => typeof x !== 'object' || x === null || (Array.isArray(x) && x.every((y) => typeof y !== 'object' || y === null))
/** A row, a step, a list of numbers: each on one line, so that a change reads as one line in a diff. */
const show = (x: unknown, pad: string): string => {
  if (flat(x) || (!Array.isArray(x) && Object.values(x as object).every(flat))) return JSON.stringify(x)
  const inner = pad + '  '
  if (Array.isArray(x)) return `[\n${x.map((y) => inner + show(y, inner)).join(',\n')}\n${pad}]`
  return `{\n${Object.entries(x as object).map(([k, y]) => `${inner}${JSON.stringify(k)}: ${show(y, inner)}`).join(',\n')}\n${pad}}`
}
export const print = (v: object) => show(v, '') + '\n'
