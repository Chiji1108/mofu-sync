// What an actor tells a stream of its rows, and a projection that keeps them from it. It is no part of the protocol, so nothing here
// is a vector. The histories of converge.test.ts have it too, among everything else; these are of it alone, so that what is rare there is common.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import fc from 'fast-check'
import { World, type Step } from '../src/world.ts'
import { runs, steps } from './steps.ts'

const server: Step['do'][] = ['serverInsert', 'serverSet', 'serverAdd', 'serverRestart', 'serverDelete', 'forget', 'deliverDownstream', 'read', 'tellAgain']
const row = { a: 1, b: null, n: 0, doc: [], partition: 'x', parentKey: 'k', exclude: [] }
const make = (table: 't' | 'm' | 'c', key = 'k'): Step => ({ do: 'serverInsert', table, key, ...row })
const remove = (table: 't' | 'm' | 'c', key = 'k'): Step => ({ do: 'serverDelete', table, key })
const tell: Step = { do: 'deliverDownstream', outcome: 'stored' }
const read = (i = 0, again = false): Step => ({ do: 'read', i, again })
const world = (...list: Step[]) => {
  const w = new World(1)
  for (const s of list) w.step(s)
  return w
}
const held = (w: World) => [...w.projection.rows.keys()].sort()

test('read in any order, some of it twice, told twice or forgotten, the projection ends as the actor is', () => {
  const some = steps(1, ['t', 'm', 'c']).filter((s) => server.includes(s.do))
  fc.assert(
    fc.property(fc.array(some, { maxLength: 60, size: 'max' }), (list) => {
      const w = world(...list)
      w.settle()
      assert.deepEqual(w.differences(), [])
    }),
    { numRuns: runs },
  )
})

test('rows that are at times too large for a record are not in the projection, and never as they once were', () => {
  const some = steps(1, ['t', 'm', 'c']).filter((s) => server.includes(s.do))
  let left = 0
  fc.assert(
    fc.property(fc.array(some, { maxLength: 60, size: 'max' }), (list) => {
      const w = new World(1)
      w.actor.large = 1
      for (const s of list) w.step(s)
      w.settle()
      assert.deepEqual(w.differences(), [])
      left += w.projection.large.size
    }),
    { numRuns: runs },
  )
  assert.ok(left > runs / 10, `${left}`)
})

test('of an actor that has ended nothing is left, in whatever order its last word is read', () => {
  const some = steps(1, ['t', 'm', 'c']).filter((s) => server.includes(s.do))
  fc.assert(
    fc.property(fc.array(some, { maxLength: 40, size: 'max' }), fc.array(fc.nat(50), { minLength: 1, maxLength: 20 }), (list, order) => {
      const w = world(...list)
      w.stream.push(w.actor.tellEnd())
      for (let i = 0; w.stream.length > 0; i++) w.step(read(order[i % order.length]!))
      assert.deepEqual(held(w), [])
    }),
    { numRuns: runs },
  )
})

test('a row read after word that the row it follows is gone is not kept', () => {
  const w = world(make('m'), make('c'), tell, remove('m'), tell)
  // The delete of the parent first, then what was told before it.
  while (w.stream.length > 0) w.step(read(w.stream.length - 1))
  assert.deepEqual(held(w), [])
})

test('a row whose delete was forgotten before it was told goes when everything has been told again', () => {
  const w = world(make('t'), tell, read(), read(), remove('t'), { do: 'forget' })
  assert.deepEqual(held(w), ['t/k'])
  // The actor finds by itself that it can no longer say what was deleted.
  w.step(tell)
  w.settle()
  assert.deepEqual(held(w), [])
})

test('a record of a pass that a later one has replaced does not bring back a row that is gone', () => {
  const w = world(make('t'), tell, remove('t'), { do: 'forget' }, tell)
  // The second pass first: it has no rows, and says that this was everything.
  while (w.stream.length > 0) w.step(read(w.stream.length - 1))
  assert.deepEqual(held(w), [])
})

test('an actor told to begin again while the stream has lost what was waiting fills an empty projection', () => {
  const w = world(make('t'), make('m'), make('c'), tell, { do: 'tellAgain', forgotten: true }, { ...tell, most: 1 } as Step, { ...tell, most: 1 } as Step)
  assert.equal(w.actor.told.all, false)
  w.settle()
  assert.deepEqual(held(w), ['c/k', 'm/k', 't/k'])
})

test('a stream that cannot be reached makes nothing grow: one telling afterwards is of the rows as they are', () => {
  const w = world(make('t'))
  for (let i = 0; i < 100; i++) w.step({ do: 'serverSet', table: 't', key: 'k', col: 'a', value: i % 3 }), w.step({ do: 'deliverDownstream', outcome: 'lost' })
  w.step(tell)
  assert.deepEqual(w.stream.map((r) => r.kind), ['row', 'all'])
})
