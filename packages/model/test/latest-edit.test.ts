import { test } from 'node:test'
import assert from 'node:assert/strict'
import fc from 'fast-check'
import { World, type Step } from '../src/world.ts'
import { history, runs, steps } from './steps.ts'

// What `latestEdit` promises: where every clock is right, the edit made last
// is what a column ends with, in whatever order the edits arrive. Where a
// clock is wrong that cannot be, and what is left is checked: an edit made
// knowing of the one held stands, no edit is of the future, and every device
// still ends as the actor is.

/** Three devices edit one column of one row, and little else happens: what takes three to go wrong. */
const few = (right: boolean): fc.Arbitrary<Step> => {
  const d = fc.integer({ min: 0, max: 2 })
  const value = fc.integer({ min: 0, max: 2 })
  return fc.oneof(
    { weight: 4, arbitrary: fc.record({ do: fc.constant('set' as const), d, table: fc.constant('t' as const), key: fc.constant('k'), col: fc.constant('a' as const), value, bad: fc.constant(false) }) },
    { weight: 3, arbitrary: fc.record({ do: fc.constant('pass' as const), time: fc.constant(1) }) },
    { weight: right ? 0 : 1, arbitrary: fc.record({ do: fc.constant('clock' as const), d, ahead: fc.integer({ min: -3, max: 3 }) }) },
    { weight: 6, arbitrary: fc.record({ do: fc.constant('sync' as const), d }) as unknown as fc.Arbitrary<Step> },
  )
}

const seen = { changes: 0, outdated: 0 }

const promises = (devices: number, tables: ('t' | 'm' | 'c')[], right: boolean) => () => {
  const without: Step['do'][] = ['rules', ...(right ? ['clock' as const] : [])]
  fc.assert(
    fc.property(history(steps(devices, tables).filter((s) => !without.includes(s.do))), (list) => {
      const w = new World(devices)
      w.actor.rules = { a: 'latestEdit', b: 'latestEdit' }
      for (const s of list) {
        const version = w.actor.version
        w.step(s)
        assert.deepEqual(w.check(), [])
        assert.deepEqual(w.actor.unheeded, [])
        if (right) assert.deepEqual(w.actor.outdated, [])
        if (w.actor.version > version) seen.changes++
      }
      w.settle()
      assert.deepEqual(w.differences(), [])
      assert.deepEqual(w.actor.unheeded, [])
      if (right) assert.deepEqual(w.actor.outdated, [])
      else if (w.actor.outdated.length > 0) seen.outdated++
    }),
    { numRuns: runs },
  )
}

/** `sync` is a device that connects, sends what it has, hears what there is, and goes away again. */
const visit = (w: World, d: number) => {
  for (const s of ['connect', 'actorReads', 'deviceReads', 'deviceReads', 'push', 'actorReads', 'deviceReads', 'disconnect'] as const) w.step({ do: s, d })
}
const three = (right: boolean) => () => {
  fc.assert(
    fc.property(fc.array(few(right), { maxLength: 30, size: 'max' }), (list) => {
      const w = new World(3)
      w.actor.rules = { a: 'latestEdit', b: 'latestEdit' }
      w.step({ do: 'serverInsert', table: 't', key: 'k', a: 0, b: 0, n: 0, doc: [], partition: 'x', parentKey: 'k', exclude: [] })
      for (const d of [0, 1, 2]) visit(w, d)
      for (const s of list) {
        if ((s.do as string) === 'sync') visit(w, (s as { d: number }).d)
        else w.step(s)
        assert.deepEqual(w.actor.unheeded, [])
        if (right) assert.deepEqual(w.actor.outdated, [])
      }
      w.settle()
      assert.deepEqual(w.differences(), [])
      if (right) assert.deepEqual(w.actor.outdated, [])
    }),
    { numRuns: runs },
  )
}

for (const right of [true, false]) {
  const clocks = right ? 'with every clock right, the edit made last stands' : 'with clocks that are wrong, an edit made knowing of the one held stands'
  test(`${clocks}: a table held whole`, promises(2, ['t'], right))
  test(`${clocks}: three devices and one column`, three(right))
  test(`${clocks}: every table, two identities`, promises(3, ['t', 'm', 'c'], right))
  test(`${clocks}: partitions and pages`, promises(2, ['m', 'c'], right))
}
test('the histories have changes, and clocks wrong enough that an earlier edit stands', () => {
  for (const [what, n] of Object.entries(seen)) assert.ok(n >= 20, `${what}: ${n}`)
  if (process.env.SEEN) console.log(seen)
})
