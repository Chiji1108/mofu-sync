import { test } from 'node:test'
import assert from 'node:assert/strict'
import fc from 'fast-check'
import { World, type Step } from '../src/world.ts'
import type { Rows } from '../src/model.ts'

/** The values of rows, without their versions. */
const values = (rows: Rows) => [...rows].sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, r]) => [k, r.a.value, r.b.value, r.n])

const key = fc.constantFrom('k', 'j')
const val = fc.integer({ min: 0, max: 3 })
const amount = fc.integer({ min: 1, max: 3 })
const col = fc.constantFrom('a' as const, 'b' as const)
const part = fc.constantFrom('x', 'y')
const identity = fc.constantFrom(1, 2)
// The app's check refuses about one change in ten.
const bad = fc.integer({ min: 0, max: 9 }).map((i) => i === 0)
const row = { a: val, b: val, n: val, part, parentKey: key, keep: fc.subarray([1, 2]).filter((k) => k.length < 2) }

const steps = (devices: number, tables: ('t' | 'm' | 'c')[]) => {
  const d = fc.integer({ min: 0, max: devices - 1 })
  const table = fc.constantFrom(...tables)
  const one = <T extends Step['do']>(name: T, rest: object = {}) => fc.record({ do: fc.constant(name), ...rest })
  return fc.oneof(
    { weight: 6, arbitrary: one('insert', { d, table, key, bad, ...row }) },
    { weight: 5, arbitrary: one('set', { d, table, key, col, value: val, bad }) },
    { weight: 3, arbitrary: one('add', { d, table, key, amount, bad }) },
    { weight: 4, arbitrary: one('delete', { d, table, key, bad }) },
    { weight: 3, arbitrary: one('connect', { d }) },
    { weight: 1, arbitrary: one('disconnect', { d }) },
    { weight: 5, arbitrary: one('push', { d }) },
    { weight: 10, arbitrary: one('actorReads', { d }) },
    { weight: 10, arbitrary: one('deviceReads', { d }) },
    { weight: 3, arbitrary: one('want', { d, part }) },
    { weight: 1, arbitrary: one('unwant', { d, part }) },
    { weight: 1, arbitrary: one('letGo', { d, part }) },
    { weight: 2, arbitrary: one('older', { d, part }) },
    { weight: 1, arbitrary: one('fetch', { d, key }) },
    { weight: 1, arbitrary: one('identity', { d, identity }) },
    { weight: 1, arbitrary: one('backup', { d }) },
    { weight: 1, arbitrary: one('restore', { d }) },
    { weight: 2, arbitrary: one('serverInsert', { table, key, ...row }) },
    { weight: 1, arbitrary: one('serverSet', { table, key, col, value: val }) },
    { weight: 1, arbitrary: one('serverAdd', { table, key, amount }) },
    { weight: 1, arbitrary: one('serverDelete', { table, key }) },
    { weight: 1, arbitrary: one('trim') },
    { weight: 1, arbitrary: one('forget') },
    { weight: 1, arbitrary: one('actorBackup') },
    { weight: 1, arbitrary: one('actorRestore') },
    { weight: 1, arbitrary: one('replay', { d }) },
    { weight: 2, arbitrary: one('handOn', { outcome: fc.constantFrom('stored', 'stored', 'lost', 'unknown') }) },
    { weight: 3, arbitrary: one('read', { i: fc.nat(20) }) },
  ) as fc.Arbitrary<Step>
}

const runs = Number(process.env.RUNS ?? 20000)
const history = (step: fc.Arbitrary<Step>) => fc.array(step, { maxLength: 120, size: 'max' })

const holds = (devices: number, tables: ('t' | 'm' | 'c')[]) => () => {
  fc.assert(
    fc.property(history(steps(devices, tables)), (list) => {
      const w = new World(devices)
      for (const s of list) {
        w.step(s)
        assert.deepEqual(w.check(), [])
      }
      w.settle()
      assert.deepEqual(w.differences(), [])
    }),
    { numRuns: runs },
  )
}

test('what a device holds as confirmed is what the actor held for it: a table held whole', holds(2, ['t']))
test('what a device holds as confirmed is what the actor held for it: every table, two identities', holds(3, ['t', 'm', 'c']))
test('what a device holds as confirmed is what the actor held for it: partitions and pages', holds(2, ['m', 'c']))

const quiet: Step['do'][] = ['insert', 'set', 'add', 'delete', 'connect', 'disconnect', 'push', 'actorReads', 'deviceReads', 'trim']

test('a device writing alone gets exactly what its app saw', () => {
  const alone = steps(1, ['t']).filter((s) => quiet.includes(s.do) && !('bad' in s && s.bad))
  fc.assert(
    fc.property(history(alone), (list) => {
      const w = new World(1)
      for (const s of list) w.step(s)
      const saw = values(w.devices[0]!.visible().t)
      w.settle()
      assert.deepEqual(w.differences(), [])
      assert.deepEqual(values(w.actor.db.t), saw)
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
const make = (d: number, table: 't' | 'm' | 'c', k: string, v: Partial<{ a: number; b: number; n: number; part: string; parentKey: string; keep: number[]; bad: boolean }> = {}): Step =>
  ({ do: 'insert', d, table, key: k, bad: false, a: 1, b: 1, n: 0, part: 'x', parentKey: 'k', keep: [], ...v })

test('an insert made without knowing of a delete does not bring the row back', () => {
  const w = new World(2)
  sync(w, 1)
  w.step({ do: 'disconnect', d: 1 })
  w.step(make(0, 't', 'k'))
  sync(w, 0)
  w.step({ do: 'delete', d: 0, table: 't', key: 'k', bad: false })
  sync(w, 0)
  w.step(make(1, 't', 'k', { a: 2, b: 2 }))
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.equal(w.actor.db.t.has('k'), false)
  assert.deepEqual(w.devices[1]!.told.map(([, v]) => v), ['gone'])
})

test('an insert made knowing of a delete makes the row again', () => {
  const w = new World(2)
  w.step(make(0, 't', 'k'))
  sync(w, 0)
  w.step({ do: 'delete', d: 0, table: 't', key: 'k', bad: false })
  sync(w, 0)
  sync(w, 1)
  w.step(make(1, 't', 'k', { a: 2, b: 2 }))
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.actor.db.t), [['k', 2, 2, 0]])
})

test('edits of a row a device made go to the row its insert met', () => {
  const w = new World(2)
  w.step(make(0, 't', 'k', { n: 1 }))
  sync(w, 0)
  w.step(make(1, 't', 'k', { a: 2, b: 2, n: 1 }))
  w.step({ do: 'set', d: 1, table: 't', key: 'k', col: 'a', value: 3, bad: false })
  w.step({ do: 'add', d: 1, table: 't', key: 'k', amount: 2, bad: false })
  w.settle()
  assert.deepEqual(w.differences(), [])
  // `a` is under *last*, so the later edit stands; `b` is under *reject*, so the row that was there keeps its own.
  assert.deepEqual(values(w.actor.db.t), [['k', 3, 1, 4]])
})

test('a row kept from an identity reaches none of its devices, and its key is free to them', () => {
  const w = new World(3)
  w.step(make(0, 't', 'k', { keep: [2] }))
  w.settle()
  assert.equal(w.devices[1]!.visible().t.has('k'), true)
  assert.equal(w.devices[2]!.visible().t.has('k'), false)
  w.step(make(2, 't', 'k', { a: 2 }))
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(w.devices[2]!.told.map(([, v]) => v), ['gone'])
})

test('a device holds a partition it wants, its newest page first, and the rows that go with those', () => {
  const w = new World(2)
  for (const k of ['k', 'j', 'l']) w.step(make(0, 'm', k))
  w.step(make(0, 'c', 'k', { parentKey: 'l' }))
  w.step(make(0, 'c', 'j', { parentKey: 'k' }))
  w.settle()
  // The device that made them does not hold the partition: once answered, the rows are not its own.
  assert.deepEqual([...w.devices[0]!.visible().m.keys()], [])
  w.step({ do: 'want', d: 1, part: 'x' })
  w.settle()
  assert.deepEqual([...w.devices[1]!.visible().m.keys()].sort(), ['j', 'l'])
  assert.deepEqual([...w.devices[1]!.visible().c.keys()], ['k'])
  w.step({ do: 'older', d: 1, part: 'x' })
  w.settle()
  assert.deepEqual([...w.devices[1]!.visible().m.keys()].sort(), ['j', 'k', 'l'])
  assert.deepEqual([...w.devices[1]!.visible().c.keys()].sort(), ['j', 'k'])
  assert.deepEqual(w.differences(), [])
})

test('a database put back from a copy sends nothing twice', () => {
  const w = new World(1)
  w.step(make(0, 't', 'k', { n: 1 }))
  w.step({ do: 'backup', d: 0 })
  w.step({ do: 'add', d: 0, table: 't', key: 'k', amount: 2, bad: false })
  w.settle()
  w.step({ do: 'restore', d: 0 })
  w.step({ do: 'add', d: 0, table: 't', key: 'k', amount: 1, bad: false })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.actor.db.t), [['k', 1, 1, 4]])
  // The insert was sent by the database that was lost, and its answer is still kept.
  assert.deepEqual(w.devices[0]!.told.map(([, v]) => v), ['applied', 'applied'])
})

test('a change the app\'s check refuses does nothing, and the app is told', () => {
  const w = new World(2)
  w.step(make(0, 't', 'k'))
  w.settle()
  w.step({ do: 'set', d: 1, table: 't', key: 'k', col: 'a', value: 3, bad: true })
  assert.deepEqual(values(w.devices[1]!.visible().t), [['k', 3, 1, 0]])
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.devices[1]!.visible().t), [['k', 1, 1, 0]])
  assert.deepEqual(w.devices[1]!.told.map(([, v]) => v), ['rejected'])
})

test('an insert that meets a row in another partition is refused', () => {
  const w = new World(2)
  w.step(make(0, 'm', 'k', { part: 'x' }))
  w.settle()
  w.step(make(1, 'm', 'k', { part: 'y', a: 2 }))
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.actor.db.m), [['k', 1, 1, 0]])
  assert.deepEqual(w.devices[1]!.told.map(([, v]) => v), ['rejected'])
})

test('an insert the app\'s check refuses makes no row, and the app is told', () => {
  const w = new World(2)
  w.step(make(0, 't', 'k', { bad: true }))
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.actor.db.t), [])
  assert.deepEqual(values(w.devices[0]!.visible().t), [])
  assert.deepEqual(w.devices[0]!.told.map(([, v]) => v), ['rejected'])
})

test('an edit made under an actor since put back from a copy is judged as made on nothing', () => {
  const w = new World(2)
  w.step(make(1, 't', 'k'))
  w.settle()
  w.step({ do: 'actorBackup' })
  w.step({ do: 'set', d: 1, table: 't', key: 'k', col: 'b', value: 2, bad: false })
  w.settle()
  // Device 0 edits on top of what it saw, and does not send it.
  w.step({ do: 'disconnect', d: 0 })
  w.step({ do: 'set', d: 0, table: 't', key: 'k', col: 'b', value: 3, bad: false })
  w.step({ do: 'actorRestore' })
  // The copy's value was not the one the edit was made on: under *reject* it is refused.
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.actor.db.t), [['k', 1, 1, 0]])
  assert.deepEqual(w.devices[0]!.told.at(-1)?.[1], 'rejected')
})

test('an insert the check refuses, where it meets a row, changes nothing', () => {
  const w = new World(2)
  w.step(make(0, 't', 'k'))
  sync(w, 0)
  // Device 1 has never heard of the row.
  w.step(make(1, 't', 'k', { a: 3, n: 2, bad: true }))
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.actor.db.t), [['k', 1, 1, 0]])
  assert.deepEqual(w.devices[1]!.told.map(([, v]) => v), ['rejected'])
})
