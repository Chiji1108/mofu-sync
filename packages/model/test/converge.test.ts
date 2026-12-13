import { test } from 'node:test'
import assert from 'node:assert/strict'
import fc from 'fast-check'
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { World, type Step } from '../src/world.ts'
import { expectOf, fileOf, print, replay, vectorOf } from '../src/vectors.ts'
import type { Rows } from '../src/model.ts'

/** The values of rows, without their versions. */
const values = (rows: Rows) => [...rows].sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, r]) => [k, r.a.value, r.b.value, r.n])
/** The set of each row. */
const sets = (rows: Rows) => [...rows].sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, r]) => [k, r.s])
/** The document of each row. */
const docs = (rows: Rows) => [...rows].sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, r]) => [k, r.doc])

const key = fc.constantFrom('k', 'j')
const val = fc.integer({ min: 0, max: 3 })
const amount = fc.integer({ min: 1, max: 3 })
const col = fc.constantFrom('a' as const, 'b' as const)
const resolution = fc.constantFrom('last' as const, 'reject' as const, 'max' as const, 'min' as const)
const rules = fc.record({ a: resolution, b: resolution })
// A partition of a document: a few of six things it may hold.
const docPart = fc.subarray([1, 2, 3, 4, 5, 6], { maxLength: 2 })
const partition = fc.constantFrom('x', 'y')
// A third identity has no device of its own: someone who signs in later.
const identity = fc.constantFrom(1, 2, 3)
// The app's check refuses about one change in ten.
const bad = fc.integer({ min: 0, max: 9 }).map((i) => i === 0)
const exclude = fc.subarray([1, 2]).filter((k) => k.length < 2)
const row = { a: val, b: val, n: val, doc: docPart, partition, parentKey: key }
// What the check says of who is sent a row: most often everyone. Some of these leave the writer out, which is refused.
const who = fc.oneof(
  { weight: 6, arbitrary: fc.constant({ exclude: [] as number[] }) },
  { weight: 2, arbitrary: fc.constantFrom({ exclude: [1] }, { exclude: [2] }) },
  { weight: 3, arbitrary: fc.constantFrom({ exclude: [], include: [1] }, { exclude: [], include: [2] }, { exclude: [], include: [1, 2] }) },
)
const sentTo = <T,>(arb: fc.Arbitrary<T>) => fc.tuple(arb, who).map(([x, v]) => ({ ...x, ...v }))

const steps = (devices: number, tables: ('t' | 'm' | 'c')[]) => {
  const d = fc.integer({ min: 0, max: devices - 1 })
  const table = fc.constantFrom(...tables)
  const one = <T extends Step['do']>(name: T, rest: object = {}) => fc.record({ do: fc.constant(name), ...rest })
  return fc.oneof(
    { weight: 6, arbitrary: sentTo(one('insert', { d, table, key, bad, ...row })) },
    { weight: 5, arbitrary: one('set', { d, table, key, col, value: val, bad }) },
    { weight: 3, arbitrary: one('add', { d, table, key, amount, bad }) },
    { weight: 4, arbitrary: one('merge', { d, table, key, payload: docPart.filter((p) => p.length > 0), bad }) },
    { weight: 3, arbitrary: one('elements', { d, table, key, value: fc.subarray([1, 2, 3, 4]), bad }) },
    { weight: 4, arbitrary: one('delete', { d, table, key, bad }) },
    { weight: 3, arbitrary: one('hold', { d, table, key, col, value: val, bad }) },
    { weight: 3, arbitrary: one('stored', { d, i: fc.nat(3) }) },
    { weight: 3, arbitrary: one('connect', { d }) },
    { weight: 1, arbitrary: one('disconnect', { d }) },
    { weight: 1, arbitrary: one('reopen', { d }) },
    { weight: 3, arbitrary: one('actorReadsEarlier', { d }) },
    { weight: 5, arbitrary: one('push', { d }) },
    { weight: 10, arbitrary: one('actorReads', { d }) },
    { weight: 10, arbitrary: one('deviceReads', { d }) },
    { weight: 3, arbitrary: one('want', { d, partition }) },
    { weight: 1, arbitrary: one('unwant', { d, partition }) },
    { weight: 1, arbitrary: one('letGo', { d, partition }) },
    { weight: 2, arbitrary: one('older', { d, partition }) },
    { weight: 1, arbitrary: one('fetch', { d, key }) },
    { weight: 1, arbitrary: one('identity', { d, identity }) },
    { weight: 4, arbitrary: one('present', { d, speaker: fc.constantFrom(0, 1), value: fc.option(val, { nil: null, freq: 4 }), exclude, bad }) },
    { weight: 2, arbitrary: one('shout', { d, exclude, bad }) },
    { weight: 1, arbitrary: one('serverShout') },
    { weight: 2, arbitrary: sentTo(one('serverInsert', { table, key, ...row })) },
    { weight: 1, arbitrary: one('serverSet', { table, key, col, value: val }) },
    { weight: 1, arbitrary: one('serverAdd', { table, key, amount }) },
    { weight: 1, arbitrary: one('serverMerge', { table, key, payload: docPart.filter((p) => p.length > 0) }) },
    { weight: 2, arbitrary: one('serverRestart', { table, key, col: fc.constantFrom('a' as const, 'b' as const, 'n' as const, 's' as const, 'doc' as const), value: val }) },
    { weight: 1, arbitrary: one('serverDelete', { table, key }) },
    { weight: 1, arbitrary: one('trim') },
    { weight: 1, arbitrary: one('rules', { rules }) },
    { weight: 1, arbitrary: one('forget') },
    { weight: 1, arbitrary: one('actorBackup') },
    { weight: 1, arbitrary: one('actorRestore') },
    { weight: 1, arbitrary: one('deploy', { breaking: fc.boolean() }) },
    { weight: 1, arbitrary: one('rollback') },
    { weight: 1, arbitrary: one('update', { d }) },
    { weight: 1, arbitrary: one('replay', { d }) },
    { weight: 2, arbitrary: one('deliverDownstream', { outcome: fc.constantFrom('stored', 'stored', 'lost', 'unknown') }) },
    { weight: 3, arbitrary: one('read', { i: fc.nat(20) }) },
  ) as fc.Arbitrary<Step>
}

const runs = Number(process.env.RUNS ?? 20000)
const history = (step: fc.Arbitrary<Step>) => fc.array(step, { maxLength: 120, size: 'max' })

const holds = (devices: number, tables: ('t' | 'm' | 'c')[]) => () => {
  fc.assert(
    // The actor starts under any resolutions, and they may change on the way: no device knows them.
    fc.property(rules, history(steps(devices, tables)), (start, list) => {
      const w = new World(devices)
      w.actor.rules = start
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

const quiet: Step['do'][] = ['insert', 'set', 'add', 'merge', 'elements', 'delete', 'hold', 'stored', 'connect', 'disconnect', 'push', 'actorReads', 'deviceReads', 'trim']

test('a device writing alone gets exactly what its app saw', () => {
  // Writes the server would refuse are left out: the app's check refusing, and a check that leaves the writer out of its own row.
  const hides = (s: Step) => s.do === 'insert' && (s.exclude.includes(1) || (s.include !== undefined && !s.include.includes(1)))
  const alone = steps(1, ['t']).filter((s) => quiet.includes(s.do) && !('bad' in s && s.bad) && !hides(s))
  fc.assert(
    fc.property(history(alone), (list) => {
      const w = new World(1)
      for (const s of list) w.step(s)
      const saw = values(w.devices[0]!.visible().t)
      const sawDocs = docs(w.devices[0]!.visible().t)
      const sawSets = sets(w.devices[0]!.visible().t)
      w.settle()
      assert.deepEqual(w.differences(), [])
      assert.deepEqual(values(w.actor.db.t), saw)
      assert.deepEqual(sets(w.actor.db.t), sawSets)
      assert.deepEqual(docs(w.actor.db.t), sawDocs)
    }),
    { numRuns: runs },
  )
})

const folder = new URL('../../../vectors/', import.meta.url)
const written = new Set<string>()
/**
 * A fixed history, and a test vector of it: its steps and the state it ends
 * in are kept in /vectors. `VECTORS=write` writes them; without it the file
 * must be what this run makes. The steps given to a new world end the same.
 */
const vector = (name: string, devices: number, body: (w: World) => void) =>
  test(name, () => {
    const w = new World(devices)
    body(w)
    const v = vectorOf(name, w)
    assert.deepEqual(expectOf(replay(v)), v.expect)
    const file = new URL(fileOf(name), folder)
    written.add(fileOf(name))
    if (process.env.VECTORS === 'write') return writeFileSync(file, print(v))
    assert.equal(existsSync(file) ? readFileSync(file, 'utf8') : '', print(v), 'the vector on disk is not what the model makes: run `pnpm vectors`')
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
const make = (d: number, table: 't' | 'm' | 'c', k: string, v: Partial<{ a: number; b: number; n: number; doc: number[]; partition: string; parentKey: string; exclude: number[]; include: number[]; bad: boolean }> = {}): Step =>
  ({ do: 'insert', d, table, key: k, bad: false, a: 1, b: 1, n: 0, doc: [], partition: 'x', parentKey: 'k', exclude: [], ...v })

vector('an insert made without knowing of a delete does not bring the row back', 2, (w) => {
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

vector('an insert made knowing of a delete makes the row again', 2, (w) => {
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

vector('edits of a row a device made go to the row its insert met', 2, (w) => {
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

vector('a row that excludes an identity reaches none of its devices, and its key is free to them', 3, (w) => {
  w.step(make(0, 't', 'k', { exclude: [2] }))
  w.settle()
  assert.equal(w.devices[1]!.visible().t.has('k'), true)
  assert.equal(w.devices[2]!.visible().t.has('k'), false)
  w.step(make(2, 't', 'k', { a: 2 }))
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(w.devices[2]!.told.map(([, v]) => v), ['gone'])
})

vector('a device holds a partition it wants, its newest page first, and the rows that follow those', 2, (w) => {
  for (const k of ['k', 'j', 'l']) w.step(make(0, 'm', k))
  w.step(make(0, 'c', 'k', { parentKey: 'l' }))
  w.step(make(0, 'c', 'j', { parentKey: 'k' }))
  w.settle()
  // The device that made them does not hold the partition: once answered, the rows are not its own.
  assert.deepEqual([...w.devices[0]!.visible().m.keys()], [])
  w.step({ do: 'want', d: 1, partition: 'x' })
  w.settle()
  assert.deepEqual([...w.devices[1]!.visible().m.keys()].sort(), ['j', 'l'])
  assert.deepEqual([...w.devices[1]!.visible().c.keys()], ['k'])
  w.step({ do: 'older', d: 1, partition: 'x' })
  w.settle()
  assert.deepEqual([...w.devices[1]!.visible().m.keys()].sort(), ['j', 'k', 'l'])
  assert.deepEqual([...w.devices[1]!.visible().c.keys()].sort(), ['j', 'k'])
  assert.deepEqual(w.differences(), [])
})

vector('a change the app\'s check refuses does nothing, and the app is told', 2, (w) => {
  w.step(make(0, 't', 'k'))
  w.settle()
  w.step({ do: 'set', d: 1, table: 't', key: 'k', col: 'a', value: 3, bad: true })
  assert.deepEqual(values(w.devices[1]!.visible().t), [['k', 3, 1, 0]])
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.devices[1]!.visible().t), [['k', 1, 1, 0]])
  assert.deepEqual(w.devices[1]!.told.map(([, v]) => v), ['rejected'])
})

vector('an insert that meets a row in another partition is refused', 2, (w) => {
  w.step(make(0, 'm', 'k', { partition: 'x' }))
  w.settle()
  w.step(make(1, 'm', 'k', { partition: 'y', a: 2 }))
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.actor.db.m), [['k', 1, 1, 0]])
  assert.deepEqual(w.devices[1]!.told.map(([, v]) => v), ['rejected'])
})

vector('an insert the app\'s check refuses makes no row, and the app is told', 2, (w) => {
  w.step(make(0, 't', 'k', { bad: true }))
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.actor.db.t), [])
  assert.deepEqual(values(w.devices[0]!.visible().t), [])
  assert.deepEqual(w.devices[0]!.told.map(([, v]) => v), ['rejected'])
})

vector('an edit made under an actor since restored is not sent to it: it is handed back to the app', 2, (w) => {
  w.step(make(1, 't', 'k'))
  w.settle()
  w.step({ do: 'actorBackup' })
  w.step({ do: 'set', d: 1, table: 't', key: 'k', col: 'b', value: 2, bad: false })
  w.settle()
  // Device 0 edits on top of what it saw, and does not send it.
  w.step({ do: 'disconnect', d: 0 })
  w.step({ do: 'set', d: 0, table: 't', key: 'k', col: 'b', value: 3, bad: false })
  w.step({ do: 'actorRestore' })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.actor.db.t), [['k', 1, 1, 0]])
  assert.deepEqual(w.devices[0]!.told.at(-1)?.[1], 'reset')
  assert.deepEqual(w.devices[0]!.discarded.map((o) => o.kind), ['set'])
  assert.deepEqual(w.devices[0]!.outbox, [])
})

vector('a push read from an earlier socket, after the device has said hello on another, is not applied; sent again it is applied once', 1, (w) => {
  w.step(make(0, 't', 'k'))
  sync(w, 0)
  w.step({ do: 'add', d: 0, table: 't', key: 'k', amount: 2, bad: false })
  w.step({ do: 'push', d: 0 })
  // The device's connection is lost with the push unread, and it connects again. The actor still has the socket.
  w.step({ do: 'reopen', d: 0 })
  w.step({ do: 'actorReads', d: 0 })
  w.step({ do: 'actorReadsEarlier', d: 0 })
  assert.equal(w.actor.db.t.get('k')!.n, 0)
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.equal(w.actor.db.t.get('k')!.n, 2)
  assert.deepEqual(w.devices[0]!.told.slice(-1).map(([, v]) => v), ['applied'])
})

vector('a push read from an earlier socket before the device says hello again is applied, and not again when it is sent on the next', 1, (w) => {
  w.step(make(0, 't', 'k'))
  sync(w, 0)
  w.step({ do: 'add', d: 0, table: 't', key: 'k', amount: 2, bad: false })
  w.step({ do: 'push', d: 0 })
  w.step({ do: 'reopen', d: 0 })
  w.step({ do: 'actorReadsEarlier', d: 0 })
  assert.equal(w.actor.db.t.get('k')!.n, 2)
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.equal(w.actor.db.t.get('k')!.n, 2)
  assert.deepEqual(w.devices[0]!.told.slice(-1).map(([, v]) => v), ['applied'])
})

vector('the change log is trimmed while a device is part way through catching up: it takes the actor whole and ends as the actor is', 2, (w) => {
  w.settle()
  w.step({ do: 'disconnect', d: 1 })
  for (const k of ['k', 'l', 'j']) {
    w.step(make(0, 't', k))
    sync(w, 0)
  }
  // Catch-up is three messages. The device reads the welcome and the first of them, and the change log is trimmed.
  w.step({ do: 'connect', d: 1 })
  w.step({ do: 'actorReads', d: 1 })
  w.step({ do: 'deviceReads', d: 1 })
  w.step({ do: 'deviceReads', d: 1 })
  assert.equal(w.devices[1]!.confirmed.t.size, 1)
  w.step({ do: 'trim' })
  w.step({ do: 'disconnect', d: 1 })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.equal(w.devices[1]!.confirmed.t.size, 3)
})

vector('an earlier socket is closed when its client says hello again, though that hello is answered incompatible', 2, (w) => {
  w.step({ do: 'connect', d: 1 })
  w.step({ do: 'deploy', breaking: false })
  w.step({ do: 'actorReads', d: 1 })
  w.step({ do: 'reopen', d: 1 })
  // The server goes back to the contract before, and the app is updated to one it does not take.
  w.step({ do: 'rollback' })
  w.step({ do: 'update', d: 1 })
  w.step({ do: 'connect', d: 1 })
  w.step({ do: 'actorReads', d: 1 })
  assert.deepEqual(w.check(), [])
})

vector('who was present on an earlier socket is gone for the others once its client says hello again', 2, (w) => {
  w.settle()
  w.step({ do: 'present', d: 0, speaker: 0, value: 1, exclude: [], bad: false })
  w.settle()
  assert.deepEqual(Object.values(w.devices[1]!.others).map((o) => o.value), [1])
  w.step({ do: 'reopen', d: 0 })
  // The actor reads the hello while it still has the earlier socket: it closes it, and tells the others.
  w.step({ do: 'actorReads', d: 0 })
  w.settle()
  assert.deepEqual(w.check(), [])
  // The device says who is present again on its new socket, and the other holds that alone.
  assert.equal(Object.keys(w.devices[1]!.others).length, 1)
})

vector('at a reset what was in flight is told removed, what was never sent is told reset, and nothing is made twice', 1, (w) => {
  w.step(make(0, 't', 'k'))
  sync(w, 0)
  // An add is applied, and the answer never reaches the device.
  w.step({ do: 'add', d: 0, table: 't', key: 'k', amount: 2, bad: false })
  w.step({ do: 'push', d: 0 })
  w.step({ do: 'actorReads', d: 0 })
  w.step({ do: 'disconnect', d: 0 })
  w.step({ do: 'actorBackup' })
  w.step({ do: 'add', d: 0, table: 't', key: 'k', amount: 5, bad: false })
  w.step({ do: 'actorRestore' })
  w.settle()
  assert.deepEqual(w.differences(), [])
  // The first add is in the copy and is not made twice; the second never reached any actor.
  assert.deepEqual(w.actor.db.t.get('k')!.n, 2)
  assert.deepEqual(w.devices[0]!.told.slice(-2).map(([, v]) => v), ['removed', 'reset'])
  assert.deepEqual(w.devices[0]!.discarded.map((o) => o.kind === 'add' && o.amount), [2, 5])
})

vector('after a reset a device knows only what the actor as it now is has told it', 2, (w) => {
  w.step(make(0, 't', 'k'))
  w.settle()
  w.step({ do: 'actorBackup' })
  // Versions the restore will take back: device 0 has seen them.
  for (const value of [2, 3, 4, 2, 3]) {
    w.step({ do: 'set', d: 1, table: 't', key: 'k', col: 'a', value, bad: false })
    w.settle()
  }
  w.step({ do: 'actorRestore' })
  w.settle()
  // Device 1 makes a row and deletes it, at versions lower than device 0 once saw. Device 0 hears of neither.
  w.step({ do: 'disconnect', d: 0 })
  w.step(make(1, 't', 'j'))
  sync(w, 1)
  w.step({ do: 'delete', d: 1, table: 't', key: 'j', bad: false })
  sync(w, 1)
  w.step(make(0, 't', 'j', { a: 9 }))
  w.settle()
  assert.deepEqual(w.differences(), [])
  // It did not know of the delete, so its insert does not bring the row back.
  assert.equal(w.actor.db.t.has('j'), false)
  assert.equal(w.devices[0]!.told.at(-1)?.[1], 'gone')
})

vector('an actor that does not take a device\'s contract says so, and the device keeps its outbox and sends nothing', 1, (w) => {
  w.step(make(0, 't', 'k'))
  sync(w, 0)
  w.step({ do: 'deploy', breaking: true })
  w.step({ do: 'add', d: 0, table: 't', key: 'k', amount: 2, bad: false })
  sync(w, 0)
  assert.equal(w.devices[0]!.incompatible, true)
  assert.equal(w.devices[0]!.outbox.length, 1)
  assert.equal(w.actor.db.t.get('k')!.n, 0)
  assert.deepEqual(w.check(), [])
})

vector('an app updated to a contract that only adds keeps its outbox, and takes the actor whole', 1, (w) => {
  w.step(make(0, 't', 'k'))
  sync(w, 0)
  w.step({ do: 'disconnect', d: 0 })
  w.step({ do: 'add', d: 0, table: 't', key: 'k', amount: 2, bad: false })
  w.step({ do: 'deploy', breaking: false })
  w.step({ do: 'update', d: 0 })
  assert.equal(w.devices[0]!.cursor, null)
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.equal(w.actor.db.t.get('k')!.n, 2)
  assert.deepEqual(w.devices[0]!.told.map(([, v]) => v), ['applied', 'applied'])
})

vector('an app updated to a contract that reads its outbox differently is reset: nothing of it is sent', 1, (w) => {
  w.step(make(0, 't', 'k'))
  sync(w, 0)
  w.step({ do: 'disconnect', d: 0 })
  w.step({ do: 'add', d: 0, table: 't', key: 'k', amount: 2, bad: false })
  w.step({ do: 'deploy', breaking: true })
  w.step({ do: 'update', d: 0 })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.equal(w.actor.db.t.get('k')!.n, 0)
  assert.deepEqual(w.devices[0]!.told.map(([, v]) => v), ['applied', 'reset'])
})

vector('a server rolled back does not take a newer app, which waits with its outbox until a server does', 1, (w) => {
  w.step(make(0, 't', 'k'))
  sync(w, 0)
  w.step({ do: 'deploy', breaking: false })
  w.step({ do: 'update', d: 0 })
  sync(w, 0)
  w.step({ do: 'rollback' })
  w.step({ do: 'add', d: 0, table: 't', key: 'k', amount: 2, bad: false })
  sync(w, 0)
  assert.equal(w.devices[0]!.incompatible, true)
  assert.equal(w.devices[0]!.outbox.length, 1)
  // Deployed again, the server takes it, and the add is made once.
  w.step({ do: 'deploy', breaking: false })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.equal(w.actor.db.t.get('k')!.n, 2)
})

vector('after a reset the app\'s document is the confirmed one: what was taken out is not sent with a later edit', 1, (w) => {
  w.step(make(0, 't', 'k'))
  sync(w, 0)
  w.step({ do: 'actorBackup' })
  w.step({ do: 'disconnect', d: 0 })
  w.step({ do: 'merge', d: 0, table: 't', key: 'k', payload: [2], bad: false })
  w.step({ do: 'actorRestore' })
  // The welcome is read, and the app writes before the actor's rows arrive.
  w.step({ do: 'connect', d: 0 })
  w.step({ do: 'actorReads', d: 0 })
  w.step({ do: 'deviceReads', d: 0 })
  assert.deepEqual(w.devices[0]!.told.at(-1)?.[1], 'reset')
  // What the app is handed says what it wrote.
  assert.deepEqual(w.devices[0]!.discarded.map((o) => o.kind === 'merge' && o.payload), [[2]])
  w.step({ do: 'merge', d: 0, table: 't', key: 'k', payload: [3], bad: false })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(w.actor.db.t.get('k')!.doc, [3])
})

vector('an actor restored keeps the contract of the server\'s build', 1, (w) => {
  w.step(make(0, 't', 'k'))
  sync(w, 0)
  w.step({ do: 'actorBackup' })
  w.step({ do: 'deploy', breaking: true })
  w.step({ do: 'update', d: 0 })
  w.step({ do: 'actorRestore' })
  sync(w, 0)
  assert.equal(w.devices[0]!.incompatible, false)
  assert.equal(w.devices[0]!.caughtUp, true)
})

vector('a device that never synced keeps its outbox when it first meets an actor', 1, (w) => {
  w.step(make(0, 't', 'k'))
  w.step({ do: 'actorBackup' })
  w.step({ do: 'actorRestore' })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.equal(w.actor.db.t.has('k'), true)
  assert.deepEqual(w.devices[0]!.told.map(([, v]) => v), ['applied'])
})

vector('an insert the check refuses, where it meets a row, changes nothing', 2, (w) => {
  w.step(make(0, 't', 'k'))
  sync(w, 0)
  // Device 1 has never heard of the row.
  w.step(make(1, 't', 'k', { a: 3, n: 2, bad: true }))
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.actor.db.t), [['k', 1, 1, 0]])
  assert.deepEqual(w.devices[1]!.told.map(([, v]) => v), ['rejected'])
})

vector('two devices write into one document while apart, and it holds both', 2, (w) => {
  w.step(make(0, 't', 'k', { doc: [1] }))
  sync(w, 0)
  sync(w, 1)
  w.step({ do: 'disconnect', d: 0 })
  w.step({ do: 'disconnect', d: 1 })
  w.step({ do: 'merge', d: 0, table: 't', key: 'k', payload: [2], bad: false })
  w.step({ do: 'merge', d: 1, table: 't', key: 'k', payload: [3], bad: false })
  // Each sees its own, on top of what is confirmed.
  assert.deepEqual(docs(w.devices[0]!.visible().t), [['k', [1, 2]]])
  assert.deepEqual(docs(w.devices[1]!.visible().t), [['k', [1, 3]]])
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(docs(w.actor.db.t), [['k', [1, 2, 3]]])
  assert.deepEqual(docs(w.devices[0]!.visible().t), [['k', [1, 2, 3]]])
  assert.deepEqual(w.devices.flatMap((dev) => dev.told.map(([, v]) => v)), ['applied', 'applied', 'applied'])
})

vector('a partition that arrives while the device has its own unsent is merged under it', 2, (w) => {
  w.step(make(0, 't', 'k'))
  sync(w, 0)
  sync(w, 1)
  w.step({ do: 'disconnect', d: 0 })
  w.step({ do: 'merge', d: 0, table: 't', key: 'k', payload: [2], bad: false })
  w.step({ do: 'merge', d: 1, table: 't', key: 'k', payload: [3], bad: false })
  sync(w, 1)
  // Device 0 connects and catches up before its own batch is applied.
  w.step({ do: 'connect', d: 0 })
  w.step({ do: 'actorReads', d: 0 })
  for (let i = 0; i < 5; i++) w.step({ do: 'deviceReads', d: 0 })
  assert.deepEqual(docs(w.devices[0]!.confirmed.t), [['k', [3]]])
  assert.deepEqual(docs(w.devices[0]!.visible().t), [['k', [2, 3]]])
  assert.deepEqual(w.check(), [])
})

vector('a merge into a row deleted meanwhile does nothing, and the app is told', 2, (w) => {
  w.step(make(0, 't', 'k', { doc: [1] }))
  sync(w, 0)
  sync(w, 1)
  w.step({ do: 'disconnect', d: 0 })
  w.step({ do: 'merge', d: 0, table: 't', key: 'k', payload: [2], bad: false })
  w.step({ do: 'delete', d: 1, table: 't', key: 'k', bad: false })
  sync(w, 1)
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(docs(w.actor.db.t), [])
  assert.deepEqual(w.devices[0]!.told.map(([, v]) => v), ['applied', 'gone'])
})

vector('a merge the check refuses is taken out of what the app sees', 1, (w) => {
  w.step(make(0, 't', 'k', { doc: [1] }))
  w.step({ do: 'merge', d: 0, table: 't', key: 'k', payload: [2], bad: true })
  assert.deepEqual(docs(w.devices[0]!.visible().t), [['k', [1, 2]]])
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(docs(w.devices[0]!.visible().t), [['k', [1]]])
  assert.deepEqual(w.devices[0]!.told.map(([, v]) => v), ['applied', 'rejected'])
})

vector('two inserts of one row each bring a document, and the row holds both', 2, (w) => {
  w.step(make(0, 't', 'k', { doc: [1] }))
  w.step(make(1, 't', 'k', { doc: [2] }))
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(docs(w.actor.db.t), [['k', [1, 2]]])
})

const others = (w: World, d: number) => Object.values(w.devices[d]!.others).map((o) => [o.identity, o.value])

vector('a presence reaches the others with who said it, reaches one who connects later, and goes when its socket closes', 3, (w) => {
  sync(w, 0)
  sync(w, 2)
  w.step({ do: 'present', d: 0, speaker: 0, value: 1, exclude: [], bad: false })
  sync(w, 0)
  sync(w, 2)
  assert.deepEqual(others(w, 2), [[1, 1]])
  // Nothing was stored for it.
  assert.equal(w.actor.version, 0)
  sync(w, 1)
  assert.deepEqual(others(w, 1), [[1, 1]])
  w.step({ do: 'disconnect', d: 0 })
  sync(w, 1)
  sync(w, 2)
  assert.deepEqual([others(w, 1), others(w, 2)], [[], []])
  // It is said again when the socket opens.
  sync(w, 0)
  sync(w, 2)
  assert.deepEqual(others(w, 2), [[1, 1]])
  assert.deepEqual(w.check(), [])
})

vector('a presence said again that excludes someone is taken from those who had the last', 3, (w) => {
  sync(w, 0)
  sync(w, 2)
  w.step({ do: 'present', d: 0, speaker: 0, value: 1, exclude: [], bad: false })
  sync(w, 0)
  sync(w, 2)
  assert.deepEqual(others(w, 2), [[1, 1]])
  w.step({ do: 'present', d: 0, speaker: 0, value: 2, exclude: [2], bad: false })
  sync(w, 0)
  sync(w, 2)
  assert.deepEqual(others(w, 2), [])
  assert.deepEqual(w.check(), [])
})

vector('an event is heard once by those connected, not by its sender, and not later', 3, (w) => {
  sync(w, 0)
  sync(w, 2)
  w.step({ do: 'shout', d: 0, exclude: [], bad: false })
  // Said while not connected, it is dropped.
  w.step({ do: 'shout', d: 1, exclude: [], bad: false })
  sync(w, 0)
  sync(w, 2)
  sync(w, 1)
  assert.deepEqual(w.devices.map((dev) => dev.heard), [[], [], [{ identity: 1, event: 1 }]])
  w.step({ do: 'serverShout' })
  w.settle()
  assert.deepEqual(w.devices.map((dev) => dev.heard.at(-1)), [{ identity: null, event: 3 }, { identity: null, event: 3 }, { identity: null, event: 3 }])
  assert.deepEqual(w.differences(), [])
})

vector('a refused document is not sent again with a later write of the same row', 1, (w) => {
  w.step(make(0, 't', 'k', { doc: [1] }))
  w.step({ do: 'merge', d: 0, table: 't', key: 'k', payload: [2], bad: true })
  w.settle()
  // The app's document is the confirmed one again. What it writes now is all that is sent.
  w.step({ do: 'merge', d: 0, table: 't', key: 'k', payload: [3], bad: false })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(docs(w.actor.db.t), [['k', [1, 3]]])
})

vector('a document refused while a later write of it waits goes again with that write', 1, (w) => {
  w.step(make(0, 't', 'k', { doc: [1] }))
  sync(w, 0)
  w.step({ do: 'merge', d: 0, table: 't', key: 'k', payload: [2], bad: true })
  w.step({ do: 'push', d: 0 })
  // Written while the first is in flight: one document holds both, and cannot be told apart.
  w.step({ do: 'merge', d: 0, table: 't', key: 'k', payload: [3], bad: false })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(docs(w.actor.db.t), [['k', [1, 2, 3]]])
  assert.deepEqual(w.devices[0]!.told.map(([, v]) => v), ['applied', 'rejected', 'applied'])
})

// ---- resolutions: how the actor resolves a write to a value column ----

const set = (d: number, value: number, col: 'a' | 'b' = 'a'): Step => ({ do: 'set', d, table: 't', key: 'k', col, value, bad: false })

vector('under max, a lower value is applied and changes nothing: no version, no entry, nothing sent to the others', 2, (w) => {
  w.step({ do: 'rules', rules: { a: 'max', b: 'last' } })
  w.step(make(0, 't', 'k', { a: 2 }))
  w.settle()
  const { version } = w.actor
  const entries = w.actor.changeLog.length
  const heard = w.socks[1]!.down.length
  w.step(set(0, 1))
  // The device shows what its app wrote: it does not know the resolution.
  assert.deepEqual(values(w.devices[0]!.visible().t), [['k', 1, 1, 0]])
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.equal(w.actor.version, version)
  assert.equal(w.actor.changeLog.length, entries)
  assert.equal(w.socks[1]!.down.length, heard)
  // The batch is answered all the same: the outbox is empty, and the app sees the confirmed value.
  assert.equal(w.devices[0]!.outbox.length, 0)
  assert.deepEqual(values(w.devices[0]!.visible().t), [['k', 2, 1, 0]])
  assert.deepEqual(w.devices[0]!.told.map(([, v]) => v), ['applied', 'applied'])
})

vector('under max, every write made offline counts, not only the last', 1, (w) => {
  w.step({ do: 'rules', rules: { a: 'max', b: 'last' } })
  w.step(make(0, 't', 'k', { a: 1 }))
  w.settle()
  w.step({ do: 'disconnect', d: 0 })
  w.step(set(0, 3))
  w.step(set(0, 2))
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.actor.db.t), [['k', 3, 1, 0]])
})

vector('a write of the app\'s on the server is not resolved: it sets the value, and a write made before it is resolved against it', 1, (w) => {
  w.step({ do: 'rules', rules: { a: 'max', b: 'last' } })
  w.step(make(0, 't', 'k', { a: 3 }))
  w.settle()
  w.step({ do: 'disconnect', d: 0 })
  w.step(set(0, 2))
  w.step({ do: 'serverSet', table: 't', key: 'k', col: 'a', value: 0 })
  assert.deepEqual(values(w.actor.db.t), [['k', 0, 1, 0]])
  w.settle()
  assert.deepEqual(w.differences(), [])
  // A reset is a write, not the undoing of what is still to come.
  assert.deepEqual(values(w.actor.db.t), [['k', 2, 1, 0]])
})

vector('the same value written again takes no version', 1, (w) => {
  w.step(make(0, 't', 'k', { a: 1 }))
  w.settle()
  const { version } = w.actor
  w.step(set(0, 1))
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.equal(w.actor.version, version)
  assert.equal(w.devices[0]!.outbox.length, 0)
})

vector('a resolution changed on the server needs nothing of a device with writes still to send', 2, (w) => {
  w.step(make(0, 't', 'k', { a: 2 }))
  w.settle()
  w.step({ do: 'disconnect', d: 1 })
  w.step(set(1, 3))
  w.step(set(1, 1))
  // Deployed while the device was away, with its writes recorded under the old resolution.
  w.step({ do: 'rules', rules: { a: 'max', b: 'last' } })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.actor.db.t), [['k', 3, 1, 0]])
})

vector('under min, the lower value stands whichever arrives last', 1, (w) => {
  w.step({ do: 'rules', rules: { a: 'min', b: 'last' } })
  w.step(make(0, 't', 'k', { a: 2 }))
  w.settle()
  w.step({ do: 'disconnect', d: 0 })
  w.step(set(0, 1))
  w.step(set(0, 3))
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.actor.db.t), [['k', 1, 1, 0]])
})

vector('a document written with nothing new, and nothing added to a counter, take no version', 1, (w) => {
  w.step(make(0, 't', 'k', { doc: [1] }))
  w.settle()
  const { version } = w.actor
  w.step({ do: 'merge', d: 0, table: 't', key: 'k', payload: [1], bad: false })
  w.step({ do: 'add', d: 0, table: 't', key: 'k', amount: 0, bad: false })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.equal(w.actor.version, version)
  assert.equal(w.devices[0]!.outbox.length, 0)
})

// ---- a set: what is sent is what a write put in and took out ----

const put = (d: number, value: number[]): Step => ({ do: 'elements', d, table: 't', key: 'k', value, bad: false })

vector('two devices write one set while apart: what each put in is in, and what each took out is out', 2, (w) => {
  w.step(make(0, 't', 'k'))
  w.step(put(0, [1, 2]))
  w.settle()
  w.step({ do: 'disconnect', d: 0 })
  w.step({ do: 'disconnect', d: 1 })
  // Each writes the set whole. Neither write is the other's undoing.
  w.step(put(0, [1, 2, 3]))
  w.step(put(1, [2, 4]))
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(sets(w.actor.db.t), [['k', [2, 3, 4]]])
})

vector('an element taken out and put in again by another is in: the writes are applied in the order they arrive', 2, (w) => {
  w.step(make(0, 't', 'k'))
  w.step(put(0, [1]))
  w.settle()
  w.step({ do: 'disconnect', d: 1 })
  w.step(put(1, []))
  w.step(put(0, [1, 2]))
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(sets(w.actor.db.t), [['k', [2]]])
  // A set written as it is changes nothing, and takes no version.
  const { version } = w.actor
  w.step(put(0, [2]))
  w.settle()
  assert.equal(w.actor.version, version)
})

vector('a row for some identities only is sent to no other, not even one who signs in later', 3, (w) => {
  w.step(make(0, 't', 'k', { include: [1] }))
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.devices[1]!.confirmed.t), [['k', 1, 1, 0]])
  assert.deepEqual(values(w.devices[2]!.confirmed.t), [])
  // Someone signs in on the third device who was no one when the row was made.
  w.step({ do: 'identity', d: 2, identity: 3 })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.devices[2]!.confirmed.t), [])
  assert.deepEqual(w.actor.leaks, [])
})

vector('a check that leaves the writer out of its own row is refused: the row is not made, and the list is not mended', 3, (w) => {
  w.step(make(0, 't', 'k', { include: [2] }))
  w.step(make(0, 't', 'j', { exclude: [1] }))
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.actor.db.t), [])
  assert.deepEqual(w.devices[0]!.told.map(([, v]) => v), ['rejected', 'rejected'])
  // The server's own insert has no writer to leave out.
  w.step({ do: 'serverInsert', table: 't', key: 'k', a: 1, b: 1, n: 0, doc: [], partition: 'x', parentKey: 'k', exclude: [], include: [2] })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.devices[2]!.confirmed.t), [['k', 1, 1, 0]])
  assert.deepEqual(values(w.devices[0]!.confirmed.t), [])
})

vector('two inserts of one key sent to different identities are not one row: the second is refused, and nothing of it is sent', 3, (w) => {
  sync(w, 1)
  w.step({ do: 'disconnect', d: 1 })
  // Alice's first device makes the row for herself and no one else.
  w.step(make(0, 't', 'k', { a: 1, include: [1] }))
  sync(w, 0)
  // Her second, not knowing, makes it for everyone, with another value.
  w.step(make(1, 't', 'k', { a: 3 }))
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.actor.db.t), [['k', 1, 1, 0]])
  assert.deepEqual(w.devices[1]!.told.map(([, v]) => v), ['rejected'])
  assert.deepEqual(values(w.devices[2]!.confirmed.t), [])
  // The same visibility, and the two are one row as before.
  w.step(make(1, 't', 'j', { include: [1] }))
  sync(w, 1)
  w.step({ do: 'disconnect', d: 0 })
  w.step(make(0, 't', 'j', { a: 2, include: [1] }))
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(w.devices[0]!.told.map(([, v]) => v), ['applied', 'applied'])
})

vector('a page whose rows are not for the reader is empty, and the reader still reaches the oldest', 3, (w) => {
  // Five messages; the three newest are for the first identity alone.
  for (const [k, include] of [['m1', undefined], ['m2', undefined], ['m3', [1]], ['m4', [1]], ['m5', [1]]] as const) {
    w.step(make(0, 'm', k, { ...(include && { include: [...include] }) }))
    sync(w, 0)
  }
  w.step({ do: 'want', d: 2, partition: 'x' })
  w.settle()
  // The newest page is two rows read and none sent: the range is held all the same.
  assert.deepEqual(values(w.devices[2]!.confirmed.m), [])
  assert.equal(w.devices[2]!.ranges.get('x')!.length > 0, true)
  for (let i = 0; i < 3; i++) {
    w.step({ do: 'older', d: 2, partition: 'x' })
    w.settle()
  }
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.devices[2]!.confirmed.m).map(([k]) => k), ['m1', 'm2'])
  assert.deepEqual(w.actor.leaks, [])
})

vector('a counter restarted by the server is not reached by an add made before it, whenever the add arrives', 2, (w) => {
  w.step(make(0, 't', 'k', { n: 5 }))
  w.settle()
  // The second device adds while it cannot be reached; the server begins the counter again.
  w.step({ do: 'disconnect', d: 1 })
  w.step({ do: 'add', d: 1, table: 't', key: 'k', amount: 3, bad: false })
  w.step({ do: 'serverRestart', table: 't', key: 'k', col: 'n', value: 0 })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.actor.db.t), [['k', 1, 1, 0]])
  assert.deepEqual(w.devices[1]!.told.map(([, v]) => v), ['reset'])
  // An add made on the counter as it is now is added.
  w.step({ do: 'add', d: 1, table: 't', key: 'k', amount: 2, bad: false })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.actor.db.t), [['k', 1, 1, 2]])
  assert.deepEqual(w.actor.stale, [])
})

vector('a highest value restarted by the server begins again: a higher one written before does not come back', 2, (w) => {
  w.step({ do: 'rules', rules: { a: 'max', b: 'last' } })
  w.step(make(0, 't', 'k', { a: 5 }))
  w.settle()
  w.step({ do: 'disconnect', d: 1 })
  w.step({ do: 'set', d: 1, table: 't', key: 'k', col: 'a', value: 9, bad: false })
  w.step({ do: 'serverRestart', table: 't', key: 'k', col: 'a', value: 0 })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.actor.db.t), [['k', 0, 1, 0]])
  w.step({ do: 'set', d: 1, table: 't', key: 'k', col: 'a', value: 3, bad: false })
  w.step({ do: 'set', d: 0, table: 't', key: 'k', col: 'a', value: 2, bad: false })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.actor.db.t), [['k', 3, 1, 0]])
})

vector('a device that hears a column was restarted no longer shows what it wrote to the column before', 1, (w) => {
  w.step(make(0, 't', 'k', { n: 5 }))
  w.settle()
  // The add is in the outbox, not yet sent, when the column's new generation arrives.
  w.step({ do: 'add', d: 0, table: 't', key: 'k', amount: 3, bad: false })
  assert.deepEqual(values(w.devices[0]!.visible().t), [['k', 1, 1, 8]])
  w.step({ do: 'serverRestart', table: 't', key: 'k', col: 'n', value: 0 })
  w.step({ do: 'deviceReads', d: 0 })
  assert.equal(w.devices[0]!.outbox.length, 1)
  assert.deepEqual(values(w.devices[0]!.visible().t), [['k', 1, 1, 0]])
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(w.devices[0]!.told.map(([, v]) => v), ['applied', 'reset'])
})

vector('a document restarted by the server is put in place of the old, and what was merged into the old is not merged into it', 2, (w) => {
  w.step(make(0, 't', 'k', { doc: [1] }))
  w.settle()
  w.step({ do: 'disconnect', d: 1 })
  w.step({ do: 'merge', d: 1, table: 't', key: 'k', payload: [2], bad: false })
  w.step({ do: 'serverRestart', table: 't', key: 'k', col: 'doc', value: 7 })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(w.actor.db.t.get('k')!.doc, [7])
  assert.deepEqual(w.devices[0]!.confirmed.t.get('k')!.doc, [7])
  // A merge made on the new document is merged into it.
  w.step({ do: 'merge', d: 1, table: 't', key: 'k', payload: [8], bad: false })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(w.actor.db.t.get('k')!.doc, [7, 8])
  assert.deepEqual(w.actor.lost, [])
})

vector('a merge made after a document was restarted carries nothing the app wrote into the old one, though that write is still in the outbox', 1, (w) => {
  w.step(make(0, 't', 'k', { doc: [1] }))
  w.settle()
  w.step({ do: 'merge', d: 0, table: 't', key: 'k', payload: [2], bad: false })
  w.step({ do: 'serverRestart', table: 't', key: 'k', col: 'doc', value: 7 })
  w.step({ do: 'deviceReads', d: 0 })
  // The app begins its document again from what arrived, and writes into that.
  w.step({ do: 'merge', d: 0, table: 't', key: 'k', payload: [8], bad: false })
  assert.equal(w.devices[0]!.outbox.length, 2)
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(w.actor.db.t.get('k')!.doc, [7, 8])
})

vector('a set restarted by the server holds what the server put there, and takes what is put in after', 2, (w) => {
  w.step(make(0, 't', 'k'))
  w.settle()
  w.step({ do: 'disconnect', d: 1 })
  w.step({ do: 'elements', d: 1, table: 't', key: 'k', value: [1, 2], bad: false })
  w.step({ do: 'serverRestart', table: 't', key: 'k', col: 's', value: 5 })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(w.actor.db.t.get('k')!.s, [5])
  w.step({ do: 'elements', d: 1, table: 't', key: 'k', value: [5, 6], bad: false })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(w.actor.db.t.get('k')!.s, [5, 6])
  assert.deepEqual(w.devices[1]!.told.map(([, v]) => v), ['reset', 'applied'])
})

vector('a column restarted with the value it held is still another generation, and every device is told', 2, (w) => {
  w.step(make(0, 't', 'k', { n: 5 }))
  w.settle()
  w.step({ do: 'disconnect', d: 1 })
  w.step({ do: 'add', d: 1, table: 't', key: 'k', amount: 3, bad: false })
  const before = w.actor.version
  w.step({ do: 'serverRestart', table: 't', key: 'k', col: 'n', value: 5 })
  assert.equal(w.actor.version, before + 1)
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.actor.db.t), [['k', 1, 1, 5]])
  assert.deepEqual(w.devices[0]!.confirmed.t.get('k')!.restarted, { n: before + 1 })
  assert.deepEqual(w.devices[1]!.told.map(([, v]) => v), ['reset'])
})

vector('a write the check would refuse, made before its column was restarted, is reset and the check is not asked', 2, (w) => {
  w.step(make(0, 't', 'k', { n: 5 }))
  w.settle()
  w.step({ do: 'disconnect', d: 1 })
  w.step({ do: 'add', d: 1, table: 't', key: 'k', amount: 3, bad: true })
  w.step({ do: 'serverRestart', table: 't', key: 'k', col: 'n', value: 0 })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.actor.db.t), [['k', 1, 1, 0]])
  assert.deepEqual(w.devices[1]!.told.map(([, v]) => v), ['reset'])
})

vector('an insert that meets a row does not reach a column the server restarted', 2, (w) => {
  sync(w, 1)
  w.step({ do: 'disconnect', d: 1 })
  w.step(make(0, 't', 'k', { n: 5 }))
  sync(w, 0)
  w.step({ do: 'serverRestart', table: 't', key: 'k', col: 'n', value: 0 })
  // The second device, not knowing of the row, makes it with a count of its own and another title.
  w.step(make(1, 't', 'k', { a: 4, n: 3 }))
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.actor.db.t), [['k', 4, 1, 0]])
})

// A reference whose attachment is not stored yet: held, shown, and not sent. `b` is under *reject*.
const hold = (d: number, value: number, bad = false): Step => ({ do: 'hold', d, table: 't', key: 'k', col: 'b', value, bad })

test('what is written after a held reference does not wait for it', () => {
  const w = new World(2)
  w.step(make(0, 't', 'k'))
  w.step(hold(0, 7))
  w.step({ do: 'set', d: 0, table: 't', key: 'k', col: 'a', value: 5, bad: false })
  sync(w, 0)
  sync(w, 1)
  // The row and the later edit are with everyone; the reference is with its writer alone.
  assert.deepEqual(values(w.actor.db.t), [['k', 5, 1, 0]])
  assert.deepEqual(values(w.devices[1]!.visible().t), [['k', 5, 1, 0]])
  assert.deepEqual(values(w.devices[0]!.visible().t), [['k', 5, 7, 0]])
  assert.equal(w.devices[0]!.outbox.length, 1)
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.actor.db.t), [['k', 5, 7, 0]])
  assert.deepEqual(w.devices[0]!.told.map(([, v]) => v), ['applied', 'applied', 'applied'])
})

test('a reference held while its row is made is not in conflict with that row', () => {
  // The insert is applied while the reference is held. The reference was written on the row as its device made it.
  const w = new World(1)
  w.step(make(0, 't', 'k'))
  w.step(hold(0, 7))
  sync(w, 0)
  w.step({ do: 'stored', d: 0, i: 0 })
  w.settle()
  assert.deepEqual(values(w.actor.db.t), [['k', 1, 7, 0]])
  assert.deepEqual(w.devices[0]!.told.map(([, v]) => v), ['applied', 'applied'])
})

test('a reference held while another device writes the column is judged as a write made when it was written', () => {
  const w = new World(2)
  w.step(make(0, 't', 'k'))
  w.settle()
  w.step(hold(0, 7))
  w.step({ do: 'set', d: 1, table: 't', key: 'k', col: 'b', value: 3, bad: false })
  sync(w, 1)
  sync(w, 0)
  // Its writer still sees its own.
  assert.deepEqual(values(w.devices[0]!.visible().t), [['k', 1, 7, 0]])
  w.settle()
  // Under *reject* the column keeps what was written meanwhile, and the writer is told.
  assert.deepEqual(values(w.actor.db.t), [['k', 1, 3, 0]])
  assert.deepEqual(w.devices[0]!.told.at(-1)?.[1], 'rejected')
  assert.deepEqual(values(w.devices[0]!.visible().t), [['k', 1, 3, 0]])
})

test('a column written again, or a row deleted, ends what was held for it', () => {
  const w = new World(1)
  w.step(make(0, 't', 'k'))
  w.step(hold(0, 7))
  w.step(hold(0, 8))
  assert.equal(w.devices[0]!.outbox.filter((o) => o.held).length, 1)
  w.step({ do: 'set', d: 0, table: 't', key: 'k', col: 'b', value: 9, bad: false })
  assert.equal(w.devices[0]!.outbox.filter((o) => o.held).length, 0)
  w.step(hold(0, 7))
  w.step({ do: 'delete', d: 0, table: 't', key: 'k', bad: false })
  assert.equal(w.devices[0]!.outbox.filter((o) => o.held).length, 0)
  w.settle()
  assert.deepEqual(values(w.actor.db.t), [])
  assert.deepEqual(w.devices[0]!.told.map(([, v]) => v), ['applied', 'applied', 'applied'])
})

test('an attachment refused: the held reference is sent, and comes back rejected', () => {
  const w = new World(1)
  w.step(make(0, 't', 'k'))
  w.step(hold(0, 7, true))
  w.settle()
  assert.deepEqual(values(w.actor.db.t), [['k', 1, 1, 0]])
  assert.deepEqual(w.devices[0]!.told.map(([, v]) => v), ['applied', 'rejected'])
  assert.deepEqual(values(w.devices[0]!.visible().t), [['k', 1, 1, 0]])
})

test('a reference held under an actor since restored is handed back to the app with the rest', () => {
  const w = new World(1)
  w.step(make(0, 't', 'k'))
  w.settle()
  w.step({ do: 'actorBackup' })
  w.step({ do: 'disconnect', d: 0 })
  w.step(hold(0, 7))
  w.step({ do: 'actorRestore' })
  // The device meets the restored actor while the reference is still held.
  sync(w, 0)
  assert.deepEqual(w.devices[0]!.outbox, [])
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.actor.db.t), [['k', 1, 1, 0]])
  assert.deepEqual(w.devices[0]!.told.at(-1), [2, 'reset'])
  assert.deepEqual(w.devices[0]!.discarded.map((o) => [o.kind, o.held]), [['set', undefined]])
})

test('every file in /vectors is a vector the model makes', () => {
  const stray = readdirSync(folder).filter((f) => f.endsWith('.json') && !written.has(f))
  if (process.env.VECTORS === 'write') return stray.forEach((f) => rmSync(new URL(f, folder)))
  assert.deepEqual(stray, [])
})
