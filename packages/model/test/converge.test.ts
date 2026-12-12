import { test } from 'node:test'
import assert from 'node:assert/strict'
import fc from 'fast-check'
import { World, type Step } from '../src/world.ts'
import type { Rows } from '../src/model.ts'

/** The values of rows, without their versions. */
const values = (rows: Rows) => [...rows].sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, r]) => [k, r.a.value, r.b.value, r.n])

const key = fc.constantFrom('k', 'j')
const val = fc.integer({ min: 0, max: 3 })
const col = fc.constantFrom('a' as const, 'b' as const)
const d = fc.integer({ min: 0, max: 1 })

const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ do: fc.constant('insert' as const), d, key, a: val, b: val, n: val }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constant('set' as const), d, key, col, value: val }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('add' as const), d, key, amount: fc.integer({ min: 1, max: 3 }) }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constant('delete' as const), d, key }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('connect' as const), d }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('disconnect' as const), d }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constant('push' as const), d }) },
  { weight: 6, arbitrary: fc.record({ do: fc.constant('actorReads' as const), d }) },
  { weight: 6, arbitrary: fc.record({ do: fc.constant('deviceReads' as const), d }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('serverInsert' as const), key, a: val, b: val, n: val }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('serverSet' as const), key, col, value: val }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('serverAdd' as const), key, amount: fc.integer({ min: 1, max: 3 }) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant('serverDelete' as const), key }) },
  { weight: 1, arbitrary: fc.constant({ do: 'trim' as const }) },
  { weight: 1, arbitrary: fc.constant({ do: 'forget' as const }) },
)

const runs = Number(process.env.RUNS ?? 20000)

test('one device and the actor agree after a simple exchange', () => {
  const w = new World(2)
  w.step({ do: 'insert', d: 0, key: 'k', a: 1, b: 2, n: 3 })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.equal(w.devices[1]!.visible().get('k')?.a.value, 1)
})

test('at every step the confirmed state is the actor\'s, and once everything is delivered every device shows what the actor holds', () => {
  fc.assert(
    fc.property(fc.array(step, { maxLength: 80, size: 'max' }), (steps) => {
      const w = new World(2)
      for (const s of steps) {
        w.step(s)
        assert.deepEqual(w.check(), [])
      }
      w.settle()
      assert.deepEqual(w.differences(), [])
    }),
    { numRuns: runs },
  )
})

const alone = step.filter((s) => !s.do.startsWith('server') && s.do !== 'forget' && (!('d' in s) || s.d === 0))

test('a device writing alone gets exactly what its app saw', () => {
  fc.assert(
    fc.property(fc.array(alone, { maxLength: 80, size: 'max' }), (steps) => {
      const w = new World(1)
      for (const s of steps) w.step(s)
      const saw = values(w.devices[0]!.visible())
      w.settle()
      assert.deepEqual(w.differences(), [])
      assert.deepEqual(values(w.actor.rows), saw)
    }),
    { numRuns: runs },
  )
})

/** Deliver everything to and from one device. */
const sync = (w: World, d: number) => {
  w.step({ do: 'connect', d })
  for (let i = 0; i < 20; i++) {
    w.step({ do: 'actorReads', d })
    w.step({ do: 'deviceReads', d })
    w.step({ do: 'push', d })
  }
}

test('an insert made without knowing of a delete does not bring the row back', () => {
  const w = new World(2)
  sync(w, 1)
  w.step({ do: 'disconnect', d: 1 })
  w.step({ do: 'insert', d: 0, key: 'k', a: 1, b: 1, n: 0 })
  sync(w, 0)
  w.step({ do: 'delete', d: 0, key: 'k' })
  sync(w, 0)
  w.step({ do: 'insert', d: 1, key: 'k', a: 2, b: 2, n: 0 })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.equal(w.actor.rows.has('k'), false)
})

test('an insert made knowing of a delete makes the row again', () => {
  const w = new World(2)
  w.step({ do: 'insert', d: 0, key: 'k', a: 1, b: 1, n: 0 })
  sync(w, 0)
  w.step({ do: 'delete', d: 0, key: 'k' })
  sync(w, 0)
  sync(w, 1)
  w.step({ do: 'insert', d: 1, key: 'k', a: 2, b: 2, n: 0 })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.actor.rows), [['k', 2, 2, 0]])
})

test('edits of a row a device made go to the row its insert met', () => {
  const w = new World(2)
  w.step({ do: 'insert', d: 0, key: 'k', a: 1, b: 1, n: 1 })
  sync(w, 0)
  w.step({ do: 'insert', d: 1, key: 'k', a: 2, b: 2, n: 1 })
  w.step({ do: 'set', d: 1, key: 'k', col: 'a', value: 3 })
  w.step({ do: 'add', d: 1, key: 'k', amount: 2 })
  w.settle()
  assert.deepEqual(w.differences(), [])
  // `a` is under *last*, so the later edit stands; `b` is under *reject*, so the row that was there keeps its own.
  assert.deepEqual(values(w.actor.rows), [['k', 3, 1, 4]])
})
