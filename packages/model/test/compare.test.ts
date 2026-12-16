import { test } from 'node:test'
import assert from 'node:assert/strict'
import fc from 'fast-check'
import type { Change } from '../src/model.ts'
import { World } from '../src/world.ts'
import { LoggingActor } from './log.ts'
import { rules, runs, steps } from './steps.ts'

// Catch-up is read from the rows and the tombstones. It was read from a log of every change. Each time a device
// connects in these histories both are worked out, and they must say the same. `RUNS` sets how many histories.

const seen = { compared: 0, something: 0, deleted: 0, remade: 0, followed: 0 }

class ComparingActor extends LoggingActor {
  protected override changedSince(cursor: number, identity: number) {
    const now = super.changedSince(cursor, identity)
    const before = this.loggedSince(cursor, identity)
    const id = (c: Change) => `${c.table}/${c.key}/${c.gen}`
    const said = new Set(now.filter((c) => c.kind === 'delete').map(id))
    // The one difference: an account of every change says the delete of a row again where its parent was deleted after it, and the parent's says that already.
    const again = (c: Change) => c.kind === 'delete' && c.table === 'c' && !said.has(id(c)) && now.some((x) => x.kind === 'delete' && x.table === 'm' && x.gen === this.parents.get(c.gen))
    seen.followed += before.filter(again).length
    const sorted = (cs: Change[]) => cs.map((c) => JSON.stringify(c)).sort()
    assert.deepEqual(sorted(now), sorted(before.filter((c) => !again(c))))
    seen.compared++
    if (now.length) seen.something++
    if (said.size) seen.deleted++
    if (now.some((c) => c.kind === 'insert' && now.some((x) => x.kind === 'delete' && x.key === c.key && x.table === c.table))) seen.remade++
    return now
  }
  /** The first generation of the parent of each row that was ever made. */
  get parents() {
    const first = (gen: number) => {
      for (const db of this.history.values()) for (const r of db.m.values()) if (r.gens.includes(gen)) return r.gens[0]!
    }
    return new Map(this.every.flatMap((e) => e.changes.flatMap(({ change: c }) => (c.kind === 'insert' && c.row.parent ? [[c.gen, first(c.row.parent.gen)] as const] : []))))
  }
}

for (const [what, devices, tables] of [['a table held whole', 2, ['t']], ['every table, two identities', 3, ['t', 'm', 'c']], ['partitions and pages', 2, ['m', 'c']]] as const) {
  test(`what a device missed is the same from the rows and tombstones as from a log of every change: ${what}`, () => {
    fc.assert(
      fc.property(rules, fc.array(fc.array(steps(devices, [...tables]), { maxLength: 40, size: 'max' }), { minLength: 4, maxLength: 4 }), (start, parts) => {
        const w = new World(devices)
        w.actor = new ComparingActor()
        w.actor.rules = start
        for (const list of parts) {
          for (const s of list) w.step(s)
          // Each connects again, hears what it missed, and sends what it has.
          for (let d = 0; d < devices; d++) {
            w.step({ do: 'disconnect', d })
            w.step({ do: 'connect', d })
            for (let i = 0; i < 5; i++) for (const s of ['actorReads', 'deviceReads', 'push'] as const) w.step({ do: s, d })
          }
        }
        w.settle()
        assert.deepEqual(w.differences(), [])
      }),
      { numRuns: Math.ceil(runs / 5) },
    )
  })
}

test('the histories compared have deletes and rows made again', () => {
  if (process.env.SEEN) console.log(seen)
  // `followed` comes up only a few times in a run.
  for (const what of ['compared', 'something', 'deleted', 'remade'] as const) assert.ok(seen[what] >= 20, `${what}: ${seen[what]}`)
})
