// Test vectors of attachments: what vectors.ts does for the model of sync.
// Their steps are the ones of attachments.ts, which is a world of its own.

import { World, type Said, type Step } from './attachments.ts'

export type Expect = {
  actor: {
    attachments: { id: number; state: 'granted' | 'stored'; size: number; grantedTo: number; upload: string }[]
    rows: { key: string; attachment: number; visibleTo: number[] }[]
    released: { upload: string; since: number }[]
  }
  storage: { objects: { name: string; parts: number[] }[]; uploads: string[] }
  /** The attachments each device waits for. */
  waiting: number[][]
  said: Said[]
}
export type Vector = { name: string; steps: Step[]; expect: Expect }

const sorted = <T>(all: Iterable<T>, by: (x: T) => string | number) => [...all].sort((x, y) => (by(x) < by(y) ? -1 : 1))

export const expectOf = (w: World): Expect => ({
  actor: {
    attachments: sorted(w.actor.attachments, ([id]) => id).map(([id, a]) => ({ id, state: a.state, size: a.size, grantedTo: a.grantedTo, upload: a.name })),
    rows: sorted(w.actor.rows, ([key]) => key).map(([key, row]) => ({ key, attachment: row.reference.id, visibleTo: sorted(row.visibleTo, (d) => d) })),
    released: w.actor.released.map((r) => ({ upload: r.name, since: r.at })),
  },
  storage: {
    objects: sorted(w.storage.objects, ([name]) => name).map(([name, parts]) => ({ name, parts })),
    uploads: sorted(w.storage.uploads.keys(), (name) => name),
  },
  waiting: [...w.waiting.values()].map((ids) => sorted(ids, (id) => id)),
  said: w.said,
})

export const vectorOf = (name: string, w: World): Vector => ({ name, steps: w.steps, expect: expectOf(w) })

/** A vector's steps given to a world made anew. */
export const replay = (v: Pick<Vector, 'steps'>): World => {
  const w = new World()
  for (const s of v.steps) w.step(s)
  return w
}
