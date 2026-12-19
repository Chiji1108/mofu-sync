import { test } from 'node:test'
import assert from 'node:assert/strict'
import fc from 'fast-check'
import { World, type Step, type Write } from '../src/world.ts'
import { expectOf, replay, vectorOf } from '../src/vectors.ts'
import { keeper } from './keep.ts'
import { history, many, rules, runs, steps } from './steps.ts'
import type { Down, Rows, Value } from '../src/model.ts'

/** The values of rows, without their versions. */
const values = (rows: Rows) => [...rows].sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, r]) => [k, r.a.value, r.b.value, r.n])
/** The set of each row. */
const sets = (rows: Rows) => [...rows].sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, r]) => [k, r.s])
/** The document of each row. */
const docs = (rows: Rows) => [...rows].sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, r]) => [k, r.doc])

const holds = (devices: number, tables: ('t' | 'm' | 'c')[], keys?: string[]) => () => {
  fc.assert(
    // The actor starts under any resolutions, and they may change on the way: no device knows them.
    fc.property(rules, history(steps(devices, tables, keys)), (start, list) => {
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
test('what a device holds as confirmed is what the actor held for it: partitions of several pages', holds(2, ['m'], many))

test('under first, a value once held stays, whatever the devices write, until the server writes or restarts the column', () => {
  const without: Step['do'][] = ['rules', 'serverSet', 'serverRestart', 'actorRestore']
  let filled = 0
  let kept = 0
  fc.assert(
    fc.property(history(steps(3, ['t', 'm', 'c']).filter((s) => !without.includes(s.do))), (list) => {
      const w = new World(3)
      w.actor.rules = { a: 'first', b: 'first' }
      const held = new Map<string, Value>()
      const look = () => {
        for (const [table, rows] of Object.entries(w.actor.db)) for (const [key, r] of rows) for (const col of ['a', 'b'] as const) {
          const at = `${table}/${key}/${r.gens[0]}/${col}`
          const was = held.get(at)
          if (was === null && r[col].value !== null) filled++
          if (was !== undefined && was !== null) assert.equal(r[col].value, was, at)
          held.set(at, r[col].value)
        }
      }
      for (const s of list) {
        w.step(s)
        look()
        assert.deepEqual(w.check(), [])
      }
      const wrote = w.devices.flatMap((d) => d.outbox).filter((op) => op.kind === 'set').length
      w.settle()
      look()
      assert.deepEqual(w.differences(), [])
      kept += wrote
    }),
    { numRuns: runs },
  )
  // The histories hold what this is about: empty columns that were given a value, and writes of one.
  assert.ok(filled > 0 && kept > 0)
})

const quiet: Step['do'][] = ['insert', 'set', 'add', 'merge', 'elements', 'entries', 'delete', 'atomic', 'connect', 'disconnect', 'push', 'actorReads', 'deviceReads']

/** A step, or the writes of one transaction. */
const each = (s: Step): Step[] => (s.do === 'atomic' ? s.writes : [s])
/** A write the app's check refuses. */
const refused = (s: Step) => 'bad' in s && s.bad

test('a device writing alone gets exactly what its app saw', () => {
  // Writes the server would refuse are left out: the app's check refusing, and a check that leaves the writer out of its own row.
  const hides = (s: Step) => s.do === 'insert' && (s.exclude.includes(1) || (s.include !== undefined && !s.include.includes(1)))
  const alone = steps(1, ['t']).filter((s) => quiet.includes(s.do) && each(s).every((w) => !refused(w) && !hides(w)))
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

test('a device writing alone is never refused an edit of its own, whatever it holds of the rows by then', () => {
  // An edit in a transaction is refused with a write beside it that the actor does not apply, as one to a row the device let go of: those are left out.
  const alone = steps(1, ['t', 'm', 'c'], many).filter((s) => s.do !== 'atomic' && [...quiet, 'pass', 'want', 'unwant', 'older', 'around', 'fetch'].includes(s.do) && !refused(s))
  let unseen = 0
  fc.assert(
    fc.property(history(alone), (list) => {
      const w = new World(1)
      w.actor.rules = { a: 'reject', b: 'reject' }
      const d = w.devices[0]!
      const sets = new Set<number>()
      const look = () => {
        for (const o of d.outbox) if (o.kind === 'set') sets.add(o.seq)
        for (const [seq, result] of d.told) assert.ok(!(result === 'rejected' && sets.has(seq)), `edit ${seq} was refused`)
      }
      for (const s of list) {
        // A row made where one is that the device has let go of is made knowing of none, and is in conflict with it.
        if (s.do === 'insert' && w.actor.db[s.table].has(s.key) && !d.visible()[s.table].has(s.key)) continue
        w.step(s)
        look()
        unseen += d.outbox.filter((o) => o.kind === 'set' && !d.confirmed[o.table].has(o.key) && w.actor.db[o.table].has(o.key)).length
      }
      w.settle()
      look()
    }),
    { numRuns: runs },
  )
  // The histories hold what this is about: an edit of a row the actor has and the device no longer does.
  assert.ok(unseen > runs / 100, `${unseen}`)
})

test('a device that never stops writing keeps its own versions of one batch, and no more', () => {
  const w = new World(3)
  const all = (what: 'connect' | 'push' | 'actorReads' | 'deviceReads', times = 1) => { for (let i = 0; i < times; i++) for (const d of [0, 2]) w.step({ do: what, d }) }
  all('connect'), all('actorReads'), all('deviceReads', 3)
  w.step(make(0, 't', 'k')), w.step(make(2, 't', 'l'))
  for (let i = 0; i < 100; i++) {
    all('push')
    // Written while the one before is on its way, so something always waits.
    for (const d of [0, 2]) w.step({ do: 'set', d, table: 't', key: d ? 'l' : 'k', bad: false, col: 'a', value: i % 5 })
    all('actorReads'), all('deviceReads', 4)
    assert.deepEqual(w.devices.map((d) => [d.outbox.length, d.own.length]), [[1, 1], [0, 0], [1, 1]])
  }
})

const { keep, strays } = keeper('')
/**
 * A fixed history, and a test vector of it: its steps and the state it ends
 * in are kept in /vectors. The steps given to a new world end the same.
 */
const vector = (name: string, devices: number, body: (w: World) => void) =>
  test(name, () => {
    const w = new World(devices)
    body(w)
    const v = vectorOf(name, w)
    assert.deepEqual(expectOf(replay(v)), v.expect)
    keep(v)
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
const make = (d: number, table: 't' | 'm' | 'c', k: string, v: Partial<{ a: number; b: Value; n: number; doc: number[]; partition: string; parentKey: string; exclude: number[]; include: number[]; bad: boolean }> = {}): Step =>
  ({ do: 'insert', d, table, key: k, bad: false, a: 1, b: 1, n: 0, doc: [], partition: 'x', parentKey: 'k', exclude: [], ...v })

vector('a row made with one it follows, that was deleted and made again in the same batch, is not told of and is on no device', 2, (w) => {
  for (const d of [0, 1]) {
    sync(w, d)
    w.step({ do: 'want', d, partition: 'x' })
    sync(w, d)
  }
  w.step(make(0, 'm', 'k', { a: 1 }))
  w.step(make(0, 'c', 'r'))
  w.step({ do: 'delete', d: 0, table: 'm', key: 'k', bad: false })
  w.step(make(0, 'm', 'k', { a: 2 }))
  w.step({ do: 'push', d: 0 })
  w.step({ do: 'actorReads', d: 0 })
  for (const s of w.socks) assert.deepEqual((s.down.at(-1) as Extract<Down, { type: 'line' }>).changes.map((c) => `${c.kind} ${c.table}`), ['insert m'])
  for (const d of [0, 1]) sync(w, d)
  for (const d of w.devices) assert.deepEqual([d.confirmed.m.get('k')!.a.value, d.confirmed.c.size], [2, 0])
  w.settle()
  assert.deepEqual(w.differences(), [])
})

vector('an edit made while the row\'s insert was on its way, of a row the device does not hold once it is confirmed, is not in conflict', 2, (w) => {
  w.step({ do: 'rules', rules: { a: 'reject', b: 'reject' } })
  sync(w, 0)
  // The app has not asked for the partition.
  w.step(make(0, 'm', 'k', { a: 1 }))
  w.step({ do: 'push', d: 0 })
  w.step({ do: 'set', d: 0, table: 'm', key: 'k', bad: false, col: 'a', value: 2 })
  for (const s of ['actorReads', 'deviceReads', 'push'] as const) w.step({ do: s, d: 0 })
  assert.equal(w.devices[0]!.confirmed.m.has('k'), false)
  sync(w, 0)
  assert.equal(w.actor.db.m.get('k')!.a.value, 2)
  assert.deepEqual(w.devices[0]!.told.map(([, r]) => r), ['applied', 'applied'])
  w.settle()
  assert.deepEqual(w.differences(), [])
})

vector('an edit of a row the device does not hold is in conflict with what another wrote after its own', 3, (w) => {
  w.step({ do: 'rules', rules: { a: 'reject', b: 'reject' } })
  sync(w, 0)
  sync(w, 2)
  w.step({ do: 'want', d: 2, partition: 'x' })
  sync(w, 2)
  w.step(make(0, 'm', 'k', { a: 1 }))
  w.step({ do: 'push', d: 0 })
  w.step({ do: 'set', d: 0, table: 'm', key: 'k', bad: false, col: 'a', value: 2 })
  w.step({ do: 'actorReads', d: 0 })
  w.step({ do: 'deviceReads', d: 2 })
  w.step({ do: 'set', d: 2, table: 'm', key: 'k', bad: false, col: 'a', value: 3 })
  w.step({ do: 'push', d: 2 })
  w.step({ do: 'actorReads', d: 2 })
  sync(w, 0)
  assert.equal(w.actor.db.m.get('k')!.a.value, 3)
  assert.deepEqual(w.devices[0]!.told.map(([, r]) => r), ['applied', 'rejected'])
  w.settle()
  assert.deepEqual(w.differences(), [])
})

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

vector('the tombstones expire after the actor has sent a device what it missed, and the socket closes before it is read: the device takes the actor whole', 2, (w) => {
  w.settle()
  w.step({ do: 'disconnect', d: 1 })
  for (const k of ['k', 'l', 'j']) {
    w.step(make(0, 't', k))
    sync(w, 0)
  }
  w.step({ do: 'connect', d: 1 })
  w.step({ do: 'actorReads', d: 1 })
  w.step({ do: 'deviceReads', d: 1 })
  assert.equal(w.devices[1]!.confirmed.t.size, 0)
  w.step({ do: 'forget' })
  w.step({ do: 'disconnect', d: 1 })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.equal(w.devices[1]!.confirmed.t.size, 3)
})

/** What the actor has sent a device that has just connected, of its rows. The device has read the welcome and nothing more. */
const missed = (w: World, d: number) => {
  w.step({ do: 'connect', d })
  w.step({ do: 'actorReads', d })
  w.step({ do: 'deviceReads', d })
  const sent = w.socks[d]!.down.flatMap((m) => (m.type === 'line' ? [m] : []))
  assert.equal(sent.length, 1, 'catch-up is one message')
  return sent[0]!.changes
}
/** Device 0 writes, with device `d` away, and what `d` is sent on its return. */
const away = (w: World, d: number, before: Step[], during: Step[][]) => {
  for (const s of before) w.step(s)
  sync(w, 0)
  sync(w, d)
  w.step({ do: 'disconnect', d })
  for (const steps of during) {
    for (const s of steps) w.step(s)
    sync(w, 0)
  }
  return missed(w, d)
}
const ends = (w: World) => {
  w.settle()
  assert.deepEqual(w.differences(), [])
}
const write = (value: number): Step => ({ do: 'set', d: 0, table: 't', key: 'k', col: 'a', value, bad: false })
const remove: Step = { do: 'delete', d: 0, table: 't', key: 'k', bad: false }

vector('a row made, changed and deleted while a device was away: the device is sent nothing of it', 2, (w) => {
  assert.deepEqual(away(w, 1, [], [[make(0, 't', 'k', { a: 3 })], [write(2)], [remove]]), [])
  ends(w)
})

vector('a value written over while a device was away: the device is sent the last alone', 2, (w) => {
  const sent = away(w, 1, [make(0, 't', 'k')], [[write(3)], [write(2)]])
  assert.deepEqual(sent.map((c) => c.kind === 'update' && c.a?.value), [2])
  ends(w)
})

vector('catch-up cut off before it is read changes nothing, and a row made before the cut and deleted after it is not left on the device', 2, (w) => {
  const sent = away(w, 1, [], [[make(0, 't', 'k')]])
  assert.deepEqual(sent.map((c) => c.kind), ['insert'])
  w.step({ do: 'disconnect', d: 1 })
  w.step(remove)
  sync(w, 0)
  assert.deepEqual(missed(w, 1), [])
  ends(w)
  assert.equal(w.devices[1]!.confirmed.t.size, 0)
})

// Whom a row excludes is said for each of its lives. Device 2 is the second identity's.
for (const [name, before, after, kinds] of [
  ['a row deleted and made again while a device was away, hidden from it now: the device is sent the delete alone', [], [2], ['delete']],
  ['a row deleted and made again while a device was away, hidden from it before: the device is sent the insert alone', [2], [], ['insert']],
  ['a row deleted and made again while a device was away, hidden from it before and now: the device is sent nothing', [2], [2], []],
  ['a row deleted and made again while a device was away, hidden from no one: the device is sent the delete and then the insert', [], [], ['delete', 'insert']],
] as [string, number[], number[], string[]][]) {
  vector(name, 3, (w) => {
    const sent = away(w, 2, [make(0, 't', 'k', { exclude: before })], [[remove, make(0, 't', 'k', { a: 2, exclude: after })]])
    assert.deepEqual(sent.map((c) => c.kind), kinds)
    ends(w)
    assert.equal(w.devices[2]!.confirmed.t.size, after.length === 0 ? 1 : 0)
  })
}

vector('a row that follows one by a generation coalesced while a device was away: the device hears of the generation first, and holds the row', 2, (w) => {
  w.step({ do: 'want', d: 0, partition: 'x' })
  w.step(make(0, 'm', 'j'))
  sync(w, 0)
  w.step({ do: 'disconnect', d: 0 })
  // Made apart under the same key, and followed by a row that names this one.
  w.step(make(1, 'm', 'j'))
  w.step(make(1, 'c', 'k', { parentKey: 'j' }))
  sync(w, 1)
  assert.deepEqual(missed(w, 0).map((c) => [c.table, c.kind]), [['m', 'update'], ['c', 'insert']])
  ends(w)
  assert.equal(w.devices[0]!.confirmed.c.size, 1)
})

vector('a document merged into the app\'s while the write of it was sent and not answered stays in it, though the row it came with is deleted', 1, (w) => {
  sync(w, 0)
  w.step(make(0, 't', 'k'))
  w.step({ do: 'merge', d: 0, table: 't', key: 'k', payload: [5], bad: false })
  // Sent, and not yet read by the actor: what the write carries is fixed.
  w.step({ do: 'push', d: 0 })
  const doc = () => w.devices[0]!.visible().t.get('k')?.doc
  // Another row of the same key comes, and the app is shown its document in its own.
  w.step({ do: 'serverInsert', table: 't', key: 'k', a: 1, b: 1, n: 0, doc: [6], partition: 'x', parentKey: 'k', exclude: [] })
  w.step({ do: 'deviceReads', d: 0 })
  assert.deepEqual(doc(), [5, 6])
  // That row goes. The app's table holds the app's document, and what was merged into it is in it still.
  w.step({ do: 'serverDelete', table: 't', key: 'k' })
  w.step({ do: 'deviceReads', d: 0 })
  assert.deepEqual(doc(), [5, 6])
  // The device made its row before that delete and knew of none: its insert is gone, and the row with it.
  ends(w)
  assert.equal(doc(), undefined)
})

vector('a document changed twice while a device was away: it is sent the document as held, and what the device wrote since is on top', 2, (w) => {
  const merge = (d: number, payload: number[]): Step => ({ do: 'merge', d, table: 't', key: 'k', payload, bad: false })
  const sent = away(w, 1, [make(0, 't', 'k', { doc: [1] })], [[merge(0, [2])], [merge(0, [3])]])
  assert.deepEqual(sent.map((c) => c.kind === 'update' && c.doc), [[1, 2, 3]])
  w.step(merge(1, [4]))
  w.step({ do: 'deviceReads', d: 1 })
  assert.deepEqual(w.devices[1]!.visible().t.get('k')!.doc, [1, 2, 3, 4])
  ends(w)
  assert.deepEqual(w.actor.db.t.get('k')!.doc, [1, 2, 3, 4])
})

vector('an edit waits while the batch before it is confirmed in catch-up and another has written the column since: it is in conflict, as for a device that was never away', 2, (w) => {
  const assign = (d: number, value: number): Step => ({ do: 'set', d, table: 't', key: 'k', col: 'b', value, bad: false })
  w.actor.rules = { a: 'overwrite', b: 'reject' }
  w.step({ do: 'rules', rules: w.actor.rules })
  w.step(make(0, 't', 'k'))
  sync(w, 0)
  sync(w, 1)
  w.step(assign(1, 2))
  w.step({ do: 'push', d: 1 })
  w.step({ do: 'actorReads', d: 1 })
  w.step(assign(1, 3))
  w.step({ do: 'disconnect', d: 1 })
  sync(w, 0)
  w.step(assign(0, 0))
  sync(w, 0)
  ends(w)
  assert.equal(w.actor.db.t.get('k')!.b.value, 0)
  assert.deepEqual(w.devices[1]!.told.map(([, v]) => v), ['applied', 'rejected'])
})

vector('an edit waits while the batch before it, of another column, is confirmed: what another wrote to its column before that batch is still in conflict with it', 2, (w) => {
  const assign = (d: number, col: 'a' | 'b', value: number): Step => ({ do: 'set', d, table: 't', key: 'k', col, value, bad: false })
  w.actor.rules = { a: 'overwrite', b: 'reject' }
  w.step({ do: 'rules', rules: w.actor.rules })
  w.step(make(0, 't', 'k'))
  sync(w, 0)
  sync(w, 1)
  w.step(assign(0, 'b', 2))
  w.step(assign(1, 'a', 3))
  w.step({ do: 'push', d: 1 })
  w.step(assign(1, 'b', 3))
  // The other's is applied first, so the batch begins after it.
  w.step({ do: 'push', d: 0 })
  w.step({ do: 'actorReads', d: 0 })
  ends(w)
  assert.equal(w.actor.db.t.get('k')!.b.value, 2)
  assert.deepEqual(w.devices[1]!.told.map(([, v]) => v), ['applied', 'rejected'])
})

vector('a row deleted and made again twice before any of it is sent is the last that was made', 2, (w) => {
  w.step(make(0, 't', 'k', { a: 0 }))
  sync(w, 0)
  sync(w, 1)
  w.step({ do: 'disconnect', d: 0 })
  for (const a of [1, 2]) {
    w.step({ do: 'delete', d: 0, table: 't', key: 'k', bad: false })
    w.step(make(0, 't', 'k', { a }))
  }
  ends(w)
  assert.equal(w.actor.db.t.get('k')!.a.value, 2)
  assert.ok(w.devices[0]!.told.every(([, v]) => v === 'applied'))
})

// Under *latestEdit*. Every row begins with 0 in `a`; a device that is away writes by its own clock.
const byEdit: Step = { do: 'rules', rules: { a: 'latestEdit', b: 'overwrite' } }
const pass = (time: number): Step => ({ do: 'pass', time })
const edit = (d: number, value: number): Step => ({ do: 'set', d, table: 't', key: 'k', col: 'a', value, bad: false })
/** All three devices hold the row and none is connected. */
const apart = (w: World) => {
  w.step(byEdit)
  w.step(make(0, 't', 'k', { a: 0 }))
  for (const d of [0, 1, 2, 0]) sync(w, d)
  for (const d of [0, 1, 2]) w.step({ do: 'disconnect', d })
}
const held = (w: World, value: number) => {
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.equal(w.actor.db.t.get('k')!.a.value, value)
}

vector('under latest edit, the edit made last stands though it arrives first, and the other is told it was rejected', 3, (w) => {
  apart(w)
  w.step(pass(1))
  w.step(edit(0, 1))
  w.step(pass(1))
  w.step(edit(1, 2))
  sync(w, 1)
  sync(w, 0)
  held(w, 2)
  assert.deepEqual(w.devices[0]!.told.map(([, v]) => v), ['applied', 'rejected'])
})

vector('under latest edit, the value held written again is a later edit of it, and one made between the two does not stand', 3, (w) => {
  apart(w)
  // Device 0 writes 1, which device 2 alone hears of; device 2 then writes 2, and device 1 writes 1 after it.
  w.step(pass(1))
  w.step(edit(0, 1))
  sync(w, 0)
  sync(w, 2)
  w.step({ do: 'disconnect', d: 2 })
  w.step(pass(1))
  w.step(edit(2, 2))
  w.step(pass(1))
  w.step(edit(1, 1))
  sync(w, 1)
  sync(w, 2)
  held(w, 1)
})

vector('under latest edit, an edit made knowing of another stands, though its device\'s clock is behind', 3, (w) => {
  apart(w)
  w.step(pass(5))
  w.step(edit(0, 1))
  sync(w, 0)
  sync(w, 1)
  w.step({ do: 'disconnect', d: 1 })
  w.step({ do: 'clock', d: 1, ahead: -9 })
  w.step(edit(1, 2))
  sync(w, 1)
  held(w, 2)
})

vector('under latest edit, an edit made knowing of another is no earlier than it: one made before both does not stand', 3, (w) => {
  apart(w)
  w.step(pass(3))
  w.step(edit(2, 3))
  w.step(pass(3))
  w.step(edit(0, 1))
  sync(w, 0)
  sync(w, 1)
  w.step({ do: 'clock', d: 1, ahead: -9 })
  w.step(edit(1, 2))
  sync(w, 1)
  sync(w, 2)
  held(w, 2)
})

vector('under latest edit, a clock that is ahead counts as the time of arrival, and an edit made after that stands', 3, (w) => {
  apart(w)
  w.step({ do: 'clock', d: 0, ahead: 100 })
  w.step(edit(0, 1))
  sync(w, 0)
  w.step(pass(1))
  w.step(edit(1, 2))
  sync(w, 1)
  held(w, 2)
})

vector('under latest edit, two edits made at one time: the one that arrives last stands', 3, (w) => {
  apart(w)
  w.step(pass(1))
  w.step(edit(0, 1))
  w.step(edit(1, 2))
  sync(w, 1)
  sync(w, 0)
  held(w, 1)
})

vector('under latest edit, two inserts of one key: each column holds the value of the one made last', 2, (w) => {
  w.step(byEdit)
  w.step(make(0, 't', 'k', { a: 1 }))
  w.step(pass(1))
  w.step(make(1, 't', 'k', { a: 2 }))
  sync(w, 1)
  sync(w, 0)
  held(w, 2)
})

vector('under latest edit, the server\'s own write is an edit made when it is written; once a column is restarted only edits made since are weighed', 3, (w) => {
  apart(w)
  w.step(pass(1))
  w.step(edit(0, 1))
  w.step(pass(1))
  w.step({ do: 'serverSet', table: 't', key: 'k', col: 'a', value: 3 })
  sync(w, 0)
  assert.equal(w.actor.db.t.get('k')!.a.value, 3)
  w.step({ do: 'serverRestart', table: 't', key: 'k', col: 'a', value: 0 })
  sync(w, 1)
  w.step({ do: 'disconnect', d: 1 })
  w.step({ do: 'clock', d: 2, ahead: -1 })
  sync(w, 2)
  w.step({ do: 'disconnect', d: 2 })
  w.step(pass(1))
  // Both know that the column was restarted. Device 2's edit is said to be made earlier than device 1's, and arrives after it.
  w.step(edit(1, 1))
  w.step(edit(2, 2))
  sync(w, 1)
  sync(w, 2)
  held(w, 1)
})

vector('a column that comes to be resolved by latest edit holds a value with no time: what arrives stands', 3, (w) => {
  w.step(make(0, 't', 'k', { a: 0 }))
  for (const d of [0, 1]) sync(w, d)
  for (const d of [0, 1]) w.step({ do: 'disconnect', d })
  w.step(pass(1))
  w.step(edit(1, 2))
  w.step(pass(1))
  w.step(edit(0, 1))
  sync(w, 0)
  w.step(byEdit)
  sync(w, 1)
  held(w, 2)
})

vector('a value written while a column was resolved otherwise has no time, though one before it had: what arrives stands', 3, (w) => {
  apart(w)
  w.step(pass(1))
  w.step(edit(1, 3))
  w.step(pass(4))
  w.step(edit(0, 1))
  sync(w, 0)
  w.step({ do: 'rules', rules: { a: 'overwrite', b: 'overwrite' } })
  w.step({ do: 'serverSet', table: 't', key: 'k', col: 'a', value: 2 })
  w.step(byEdit)
  sync(w, 1)
  held(w, 3)
})

vector('a write that changed nothing while a column was resolved otherwise leaves the time of the value held', 3, (w) => {
  apart(w)
  w.step(pass(1))
  w.step(edit(1, 2))
  w.step(edit(2, 1))
  w.step(pass(1))
  w.step(edit(0, 3))
  sync(w, 0)
  w.step({ do: 'rules', rules: { a: 'max', b: 'overwrite' } })
  sync(w, 2)
  w.step(byEdit)
  sync(w, 1)
  held(w, 3)
  assert.deepEqual(w.devices[1]!.told.map(([, v]) => v), ['rejected'])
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

vector('let in anew, as another member than before, a device is handed back what it had not sent, and is told what was applied of the rest', 1, (w) => {
  w.step(make(0, 't', 'k'))
  sync(w, 0)
  // An add is applied, and the answer never reaches the device. Another is written after.
  w.step({ do: 'add', d: 0, table: 't', key: 'k', amount: 2, bad: false })
  w.step({ do: 'push', d: 0 })
  w.step({ do: 'actorReads', d: 0 })
  w.step({ do: 'disconnect', d: 0 })
  w.step({ do: 'add', d: 0, table: 't', key: 'k', amount: 5, bad: false })
  // Removed and invited again meanwhile, which the device knows nothing of.
  w.step({ do: 'identity', d: 0, identity: 3 })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(w.actor.db.t.get('k')!.n, 2)
  assert.deepEqual(w.devices[0]!.told.slice(-2).map(([, v]) => v), ['applied', 'reset'])
  assert.deepEqual(w.devices[0]!.discarded.map((o) => o.kind === 'add' && o.amount), [5])
})

vector('an in-flight batch that the actor never applied is handed back as never sent, where the device is let in anew', 1, (w) => {
  w.step(make(0, 't', 'k'))
  sync(w, 0)
  w.step({ do: 'add', d: 0, table: 't', key: 'k', amount: 2, bad: false })
  w.step({ do: 'push', d: 0 })
  w.step({ do: 'disconnect', d: 0 })
  w.step({ do: 'identity', d: 0, identity: 3 })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(w.actor.db.t.get('k')!.n, 0)
  assert.deepEqual(w.devices[0]!.told.at(-1)![1], 'reset')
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
  // The welcome is read, and then the actor's rows: the device is reset as they replace what it held.
  w.step({ do: 'connect', d: 0 })
  w.step({ do: 'actorReads', d: 0 })
  w.step({ do: 'deviceReads', d: 0 })
  assert.deepEqual(w.devices[0]!.told.at(-1)?.[1], 'applied')
  w.step({ do: 'deviceReads', d: 0 })
  assert.deepEqual(w.devices[0]!.told.at(-1)?.[1], 'reset')
  // What the app is handed says what it wrote.
  assert.deepEqual(w.devices[0]!.discarded.map((o) => o.kind === 'merge' && o.payload), [[2]])
  w.step({ do: 'merge', d: 0, table: 't', key: 'k', payload: [3], bad: false })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(w.actor.db.t.get('k')!.doc, [3])
})

const add = (d: number, amount: number): Step => ({ do: 'add', d, table: 't', key: 'k', amount, bad: false })
const count = (w: World) => w.actor.db.t.get('k')!.n

vector('a device set back before a batch the actor applied is found at the welcome, and goes on as a new client', 2, (w) => {
  w.step(make(0, 't', 'k'))
  sync(w, 0)
  w.step(add(0, 1))
  w.step({ do: 'deviceBackup', d: 0 })
  sync(w, 0)
  w.step({ do: 'push', d: 0 })
  w.step({ do: 'actorReads', d: 0 })
  w.step({ do: 'deviceReads', d: 0 })
  w.step({ do: 'deviceRestore', d: 0 })
  // It would be given the seq of the operation that was applied, and be taken for it.
  w.step(add(0, 2))
  sync(w, 0)
  assert.equal(w.devices[0]!.unconfirmed, true)
  assert.equal(w.devices[0]!.outbox.length, 2)
  assert.equal(count(w), 1)
  w.step({ do: 'startAsNewClient', d: 0 })
  assert.deepEqual(w.devices[0]!.told.slice(-2).map(([, o]) => o), ['removed', 'removed'])
  w.step(add(0, 3))
  w.settle()
  assert.deepEqual(w.differences(), [])
  // The one applied before is not added twice, and what is written from here on is.
  assert.equal(count(w), 4)
})

vector('a device set back is found though it has since given more seqs than the actor has seen', 1, (w) => {
  w.step(make(0, 't', 'k'))
  sync(w, 0)
  w.step({ do: 'deviceBackup', d: 0 })
  w.step(add(0, 1))
  w.step({ do: 'push', d: 0 })
  w.step({ do: 'actorReads', d: 0 })
  w.step({ do: 'deviceReads', d: 0 })
  w.step({ do: 'deviceRestore', d: 0 })
  for (const n of [1, 2, 3]) w.step(add(0, n))
  sync(w, 0)
  assert.equal(w.devices[0]!.unconfirmed, true)
  assert.equal(count(w), 1)
})

vector('a device set back to where the actor has applied nothing of its since goes on as it was', 2, (w) => {
  w.step(make(0, 't', 'k'))
  sync(w, 0)
  w.step({ do: 'deviceBackup', d: 0 })
  w.step(add(0, 1))
  sync(w, 1)
  w.step(add(1, 1))
  sync(w, 1)
  w.step({ do: 'push', d: 1 })
  w.step({ do: 'actorReads', d: 1 })
  w.step({ do: 'deviceRestore', d: 0 })
  w.step(add(0, 2))
  sync(w, 0)
  assert.equal(w.devices[0]!.unconfirmed, false)
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.equal(count(w), 3)
})

vector('a device set back that meets an actor restored is found before it is reset', 1, (w) => {
  w.step({ do: 'connect', d: 0 })
  w.step({ do: 'actorReads', d: 0 })
  w.step({ do: 'deviceReads', d: 0 })
  w.step({ do: 'deviceReads', d: 0 })
  w.step(make(0, 't', 'k'))
  w.step({ do: 'deviceBackup', d: 0 })
  w.step({ do: 'push', d: 0 })
  w.step({ do: 'actorReads', d: 0 })
  w.step({ do: 'actorBackup' })
  w.step({ do: 'deviceRestore', d: 0 })
  w.step({ do: 'actorRestore' })
  sync(w, 0)
  // Not told `reset`, which says that it was never sent.
  assert.equal(w.devices[0]!.unconfirmed, true)
  assert.deepEqual(w.devices[0]!.told, [])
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

const set = (d: number, value: Value, col: 'a' | 'b' = 'a'): Step => ({ do: 'set', d, table: 't', key: 'k', col, value, bad: false })

vector('under max, a lower value is applied and changes nothing: no version, no entry, nothing sent to the others', 2, (w) => {
  w.step({ do: 'rules', rules: { a: 'max', b: 'overwrite' } })
  w.step(make(0, 't', 'k', { a: 2 }))
  w.settle()
  const { version } = w.actor
  const heard = w.socks[1]!.down.length
  w.step(set(0, 1))
  // The device shows what its app wrote: it does not know the resolution.
  assert.deepEqual(values(w.devices[0]!.visible().t), [['k', 1, 1, 0]])
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.equal(w.actor.version, version)
  assert.equal(w.socks[1]!.down.length, heard)
  // The batch is answered all the same: the outbox is empty, and the app sees the confirmed value.
  assert.equal(w.devices[0]!.outbox.length, 0)
  assert.deepEqual(values(w.devices[0]!.visible().t), [['k', 2, 1, 0]])
  assert.deepEqual(w.devices[0]!.told.map(([, v]) => v), ['applied', 'applied'])
})

vector('under max, every write made offline counts, not only the last', 1, (w) => {
  w.step({ do: 'rules', rules: { a: 'max', b: 'overwrite' } })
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
  w.step({ do: 'rules', rules: { a: 'max', b: 'overwrite' } })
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

vector('two devices write the same value apart: the second is applied and takes no version', 2, (w) => {
  w.step(make(0, 't', 'k', { a: 1 }))
  w.settle()
  for (const d of [0, 1]) w.step({ do: 'disconnect', d })
  w.step(set(0, 2))
  w.step(set(1, 2))
  sync(w, 0)
  const { version } = w.actor
  sync(w, 1)
  assert.equal(w.actor.version, version)
  assert.deepEqual(w.devices[1]!.told.slice(-1).map(([, v]) => v), ['applied'])
  w.settle()
  assert.deepEqual(w.differences(), [])
})

vector('the value a column holds written to it again is not an edit: the device records nothing', 1, (w) => {
  w.step(make(0, 't', 'k', { a: 1 }))
  w.settle()
  const { version } = w.actor
  w.step(set(0, 1))
  assert.equal(w.devices[0]!.outbox.length, 0)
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
  w.step({ do: 'rules', rules: { a: 'max', b: 'overwrite' } })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.actor.db.t), [['k', 3, 1, 0]])
})

vector('under min, the lower value stands whichever arrives last', 1, (w) => {
  w.step({ do: 'rules', rules: { a: 'min', b: 'overwrite' } })
  w.step(make(0, 't', 'k', { a: 2 }))
  w.settle()
  w.step({ do: 'disconnect', d: 0 })
  w.step(set(0, 1))
  w.step(set(0, 3))
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.actor.db.t), [['k', 1, 1, 0]])
})

const first: Step = { do: 'rules', rules: { a: 'first', b: 'first' } }

vector('under first, the value that arrives first stands, and a later one is applied and changes nothing, made knowing of it or not', 3, (w) => {
  w.step(first)
  w.step(make(0, 't', 'k', { b: null }))
  w.settle()
  for (const d of [0, 1]) w.step({ do: 'disconnect', d })
  // Both take it while apart. Bob's reaches the actor first, though he wrote last.
  w.step(set(0, 1, 'b'))
  w.step(set(1, 2, 'b'))
  sync(w, 1)
  sync(w, 0)
  const { version } = w.actor
  // And one that has seen who has it.
  w.step(set(2, 3, 'b'))
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.actor.db.t), [['k', 1, 2, 0]])
  assert.equal(w.actor.version, version)
  assert.deepEqual(w.devices.map((d) => d.told.at(-1)![1]), ['applied', 'applied', 'applied'])
})

vector('under first, null is no value: one takes its place, and it takes the place of none', 1, (w) => {
  w.step(first)
  w.step(make(0, 't', 'k', { b: null }))
  w.step(set(0, 2, 'b'))
  w.step(set(0, null, 'b'))
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.actor.db.t), [['k', 1, 2, 0]])
})

vector('under first, a column that is never null holds what its row was made with, also where a second insert meets the row', 2, (w) => {
  w.step(first)
  for (const d of [0, 1]) w.step({ do: 'disconnect', d })
  w.step(make(0, 't', 'k', { a: 1, b: null }))
  w.step(make(1, 't', 'k', { a: 2, b: 3 }))
  sync(w, 0)
  sync(w, 1)
  w.step(set(1, 3))
  w.settle()
  assert.deepEqual(w.differences(), [])
  // What the first insert left empty, the second fills.
  assert.deepEqual(values(w.actor.db.t), [['k', 1, 3, 0]])
})

vector('under first, the server\'s own write stands, and a column it restarts takes the first value written since', 2, (w) => {
  w.step(first)
  w.step(make(0, 't', 'k', { a: 1 }))
  w.settle()
  w.step({ do: 'serverSet', table: 't', key: 'k', col: 'b', value: 2 })
  assert.deepEqual(values(w.actor.db.t), [['k', 1, 2, 0]])
  w.settle()
  w.step({ do: 'disconnect', d: 1 })
  w.step(set(1, 1, 'b'))
  w.step({ do: 'serverRestart', table: 't', key: 'k', col: 'b', value: null })
  w.settle()
  // Written before the column was restarted: it does not reach it.
  assert.deepEqual(w.devices[1]!.told.at(-1)![1], 'reset')
  w.step(set(0, 3, 'b'))
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.actor.db.t), [['k', 1, 3, 0]])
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

// ---- an atomic transaction: its writes are applied all or none ----

const row = (d: number, k: string) => make(d, 't', k) as Write

vector('the writes of an atomic transaction are applied all or none: one made on a row that another deleted undoes the rows made with it', 2, (w) => {
  w.step(make(0, 't', 'k'))
  w.settle()
  w.step({ do: 'disconnect', d: 1 })
  w.step({ do: 'delete', d: 0, table: 't', key: 'k', bad: false })
  // It does not know that the row is gone, and writes to it in a transaction with a row of its own, and a row beside them.
  w.step({ do: 'atomic', d: 1, writes: [row(1, 'j'), { do: 'add', d: 1, table: 't', key: 'k', amount: 2, bad: false }] })
  w.step(make(1, 't', 'l'))
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual([...w.actor.db.t.keys()], ['l'])
  assert.deepEqual(w.devices[1]!.told.map(([, v]) => v), ['rejected', 'gone', 'applied'])
})

vector('the writes of an atomic transaction that are all applied stand, and one the app\'s check refuses undoes the others', 2, (w) => {
  w.step({ do: 'atomic', d: 0, writes: [row(0, 'k'), row(0, 'j'), { do: 'add', d: 0, table: 't', key: 'k', amount: 2, bad: false }] })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual([...w.actor.db.t].map(([k, r]) => [k, r.n]), [['k', 2], ['j', 0]])
  const { version } = w.actor
  w.step({ do: 'atomic', d: 1, writes: [{ do: 'add', d: 1, table: 't', key: 'k', amount: 1, bad: false }, { do: 'delete', d: 1, table: 't', key: 'j', bad: true }] })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual([w.actor.version, w.actor.db.t.get('k')!.n, w.actor.db.t.has('j')], [version, 2, true])
  assert.deepEqual(w.devices[1]!.told.map(([, v]) => v), ['rejected', 'rejected'])
})

// ---- a map: what is sent is the keys a write set and removed ----

const map = (d: number, value: Record<string, number>): Step => ({ do: 'entries', d, table: 't', key: 'k', value, bad: false })

vector('two devices write one map while apart: the keys each set are set, and those each removed are out', 2, (w) => {
  w.step(make(0, 't', 'k'))
  w.step(map(0, { x: 1, y: 1 }))
  w.settle()
  w.step({ do: 'disconnect', d: 0 })
  w.step({ do: 'disconnect', d: 1 })
  // Each writes the map whole. Neither write is the other's undoing: a key one did not touch is as the other left it.
  w.step(map(0, { x: 2, y: 1 }))
  w.step(map(1, { x: 1, z: 3 }))
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(w.actor.db.t.get('k')!.m, { x: 2, z: 3 })
})

vector('of two writes of one key of a map the one that arrives last stands, and a key removed and set again is set', 2, (w) => {
  w.step(make(0, 't', 'k'))
  w.step(map(0, { x: 1 }))
  w.settle()
  w.step({ do: 'disconnect', d: 1 })
  w.step(map(1, { x: 3, y: 1 }))
  w.step(map(0, {}))
  w.step(map(0, { x: 2 }))
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(w.actor.db.t.get('k')!.m, { x: 3, y: 1 })
  // A map written as it is changes nothing, and takes no version.
  const { version } = w.actor
  w.step(map(0, { y: 1, x: 3 }))
  w.settle()
  assert.equal(w.actor.version, version)
})

vector('a map restarted by the server holds what the server put there, and takes what is set after', 2, (w) => {
  w.step(make(0, 't', 'k'))
  w.settle()
  w.step({ do: 'disconnect', d: 1 })
  w.step(map(1, { y: 1 }))
  w.step({ do: 'serverRestart', table: 't', key: 'k', col: 'm', value: 2 })
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(w.actor.db.t.get('k')!.m, { x: 2 })
  w.step(map(1, { x: 2, z: 1 }))
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(w.actor.db.t.get('k')!.m, { x: 2, z: 1 })
  assert.deepEqual(w.devices[1]!.told.map(([, v]) => v), ['reset', 'applied'])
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
  w.step({ do: 'rules', rules: { a: 'max', b: 'overwrite' } })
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

vector('a write made after a device learned the actor was restored, on the rows it still holds of the one before, is not sent to the actor that was restored', 2, (w) => {
  w.step({ do: 'serverInsert', table: 't', key: 'k', a: 1, b: 1, n: 0, doc: [], partition: 'x', parentKey: 'k', exclude: [] })
  w.step({ do: 'actorBackup' })
  w.step({ do: 'serverRestart', table: 't', key: 'k', col: 'a', value: 2 })
  sync(w, 0)
  w.step({ do: 'actorRestore' })
  w.step({ do: 'connect', d: 0 })
  w.step({ do: 'actorReads', d: 0 })
  w.step({ do: 'deviceReads', d: 0 })
  // Welcomed by the actor that was restored, and with the rows of the one before.
  w.step(set(0, 3))
  w.settle()
  assert.deepEqual(w.differences(), [])
  assert.deepEqual(values(w.actor.db.t), [['k', 1, 1, 0]])
  assert.deepEqual(w.devices[0]!.told.map(([, v]) => v), ['reset'])
  assert.deepEqual(w.devices[0]!.discarded.map((o) => o.kind), ['set'])
})

vector('a row deleted, made again and deleted again while a device is away: it is told of the life it had', 2, (w) => {
  w.step(make(0, 't', 'k'))
  w.settle()
  const held = w.devices[1]!.confirmed.t.get('k')!.gens[0]!
  w.step({ do: 'disconnect', d: 1 })
  w.step({ do: 'serverDelete', table: 't', key: 'k' })
  w.step({ do: 'serverInsert', table: 't', key: 'k', a: 2, b: 2, n: 0, doc: [], partition: 'x', parentKey: 'k', exclude: [1] })
  w.step({ do: 'serverDelete', table: 't', key: 'k' })
  assert.deepEqual(missed(w, 1).map((c) => [c.kind, c.gen]), [['delete', held]])
  w.settle()
  assert.deepEqual(w.differences(), [])
})

/** The actor holds these rows in one partition, in this order, and nobody else a write to send. A page is two of them. */
const filled = (w: World, keys: string[], partition = 'x') => {
  for (const key of keys) w.step({ do: 'serverInsert', table: 'm', key, a: 1, b: 1, n: 0, doc: [], partition, parentKey: 'k', exclude: [] })
}
const rowsOf = (w: World, d: number) => [...w.devices[d]!.visible().m.keys()].sort()
const rangesOf = (w: World, d: number) => [...(w.devices[d]!.ranges.get('x') ?? [])].map((r) => [r.after, r.through])

vector('a row fetched from far back is kept current, and older pages go on from the head and not from it', 1, (w) => {
  filled(w, ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7'])
  w.step({ do: 'want', d: 0, partition: 'x' })
  w.step({ do: 'fetch', d: 0, key: 'm2' })
  w.settle()
  assert.deepEqual([rowsOf(w, 0), rangesOf(w, 0)], [['m2', 'm6', 'm7'], [[1, 2], [5, null]]])
  w.step({ do: 'disconnect', d: 0 })
  w.step({ do: 'serverSet', table: 'm', key: 'm2', col: 'a', value: 3 })
  w.step({ do: 'serverSet', table: 'm', key: 'm3', col: 'a', value: 3 })
  w.settle()
  assert.equal(w.devices[0]!.visible().m.get('m2')!.a.value, 3)
  w.step({ do: 'older', d: 0, partition: 'x' })
  w.settle()
  assert.deepEqual([rowsOf(w, 0), rangesOf(w, 0)], [['m2', 'm4', 'm5', 'm6', 'm7'], [[1, 2], [3, null]]])
  w.step({ do: 'older', d: 0, partition: 'x' })
  w.settle()
  // The two have met, and are one range.
  assert.deepEqual(rangesOf(w, 0), [[1, null]])
  w.step({ do: 'older', d: 0, partition: 'x' })
  w.settle()
  assert.deepEqual([rowsOf(w, 0).length, rangesOf(w, 0)], [7, [[0, null]]])
  assert.deepEqual(w.differences(), [])
})

vector('a device reads on from a place far back, both ways, until what it holds there meets the head', 2, (w) => {
  filled(w, ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9'])
  w.step({ do: 'around', d: 0, partition: 'x', at: 4 })
  w.settle()
  assert.deepEqual([rowsOf(w, 0), rangesOf(w, 0)], [['m3', 'm4', 'm5', 'm6', 'm8', 'm9'], [[2, 6], [7, null]]])
  // What is between them is not held, so a change there is passed over, and a new row is the head's.
  w.step({ do: 'serverSet', table: 'm', key: 'm7', col: 'a', value: 3 })
  w.step({ do: 'serverSet', table: 'm', key: 'm5', col: 'a', value: 3 })
  filled(w, ['n1'])
  w.settle()
  assert.deepEqual([rowsOf(w, 0), w.devices[0]!.visible().m.get('m5')!.a.value], [['m3', 'm4', 'm5', 'm6', 'm8', 'm9', 'n1'], 3])
  w.step({ do: 'around', d: 0, partition: 'x', at: 6 })
  w.settle()
  assert.deepEqual([rowsOf(w, 0).length, rangesOf(w, 0)], [8, [[2, null]]])
  assert.equal(w.devices[0]!.visible().m.get('m7')!.a.value, 3)
  // A place nothing has come to yet is the present, and one before the first row is the beginning.
  w.step({ do: 'around', d: 1, partition: 'x', at: 99 })
  w.settle()
  assert.deepEqual(rangesOf(w, 1), [[8, null]])
  w.step({ do: 'around', d: 1, partition: 'x', at: 0 })
  w.settle()
  assert.deepEqual(rangesOf(w, 1), [[0, 2], [8, null]])
  assert.deepEqual(w.differences(), [])
})

vector('a place wanted while away is asked for after a full resync, and not of another actor', 1, (w) => {
  filled(w, ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7'])
  w.step({ do: 'want', d: 0, partition: 'x' })
  w.settle()
  w.step({ do: 'disconnect', d: 0 })
  w.step({ do: 'around', d: 0, partition: 'x', at: 2 })
  w.step({ do: 'serverDelete', table: 'm', key: 'm7' })
  w.step({ do: 'forget' })
  w.settle()
  assert.deepEqual([rowsOf(w, 0), rangesOf(w, 0)], [['m1', 'm2', 'm3', 'm4', 'm5', 'm6'], [[0, null]]])
  assert.deepEqual(w.differences(), [])
})

vector('an insert that arrives before the first page is passed over and is in the page', 1, (w) => {
  filled(w, ['m1'])
  w.settle()
  w.step({ do: 'want', d: 0, partition: 'x' })
  w.step({ do: 'push', d: 0 })
  filled(w, ['m2'])
  w.step({ do: 'deviceReads', d: 0 })
  assert.deepEqual(rowsOf(w, 0), [])
  w.step({ do: 'actorReads', d: 0 })
  w.step({ do: 'deviceReads', d: 0 })
  assert.deepEqual(rowsOf(w, 0), ['m1', 'm2'])
  filled(w, ['m3', 'm4'])
  w.settle()
  assert.deepEqual([rowsOf(w, 0), rangesOf(w, 0)], [['m1', 'm2', 'm3', 'm4'], [[0, null]]])
  assert.deepEqual(w.differences(), [])
})

vector('a partition let go of while a page of it is on its way: the page is passed over, and it can be taken up again', 1, (w) => {
  filled(w, ['m1', 'm2', 'm3'])
  w.step({ do: 'want', d: 0, partition: 'x' })
  w.settle()
  w.step({ do: 'older', d: 0, partition: 'x' })
  w.step({ do: 'actorReads', d: 0 })
  w.step({ do: 'unwant', d: 0, partition: 'x' })
  assert.deepEqual(rowsOf(w, 0), [])
  w.step({ do: 'deviceReads', d: 0 })
  assert.deepEqual([rowsOf(w, 0), rangesOf(w, 0)], [[], []])
  w.step({ do: 'want', d: 0, partition: 'x' })
  w.settle()
  assert.deepEqual([rowsOf(w, 0), rangesOf(w, 0)], [['m2', 'm3'], [[1, null]]])
  assert.deepEqual(w.differences(), [])
})

vector('older rows and a row by its key, wanted while away, are asked for when the device is back', 1, (w) => {
  filled(w, ['m1', 'm2', 'm3', 'm4', 'm5', 'm6'])
  w.step({ do: 'want', d: 0, partition: 'x' })
  w.settle()
  w.step({ do: 'disconnect', d: 0 })
  w.step({ do: 'older', d: 0, partition: 'x' })
  w.step({ do: 'fetch', d: 0, key: 'm1' })
  w.step({ do: 'fetch', d: 0, key: 'nothing' })
  w.settle()
  assert.deepEqual([rowsOf(w, 0), rangesOf(w, 0)], [['m1', 'm3', 'm4', 'm5', 'm6'], [[0, 1], [2, null]]])
  assert.deepEqual(w.differences(), [])
})

vector('a full resync sends nothing of a partition: the device takes up its newest page again, and no more', 1, (w) => {
  filled(w, ['m1', 'm2', 'm3', 'm4', 'm5'])
  w.step({ do: 'want', d: 0, partition: 'x' })
  w.settle()
  w.step({ do: 'older', d: 0, partition: 'x' })
  w.settle()
  assert.deepEqual(rangesOf(w, 0), [[1, null]])
  w.step({ do: 'disconnect', d: 0 })
  w.step({ do: 'serverDelete', table: 'm', key: 'm5' })
  w.step({ do: 'forget' })
  for (const what of ['connect', 'actorReads', 'deviceReads', 'deviceReads'] as const) w.step({ do: what, d: 0 })
  assert.deepEqual([rowsOf(w, 0), rangesOf(w, 0)], [[], []])
  w.settle()
  assert.deepEqual([rowsOf(w, 0), rangesOf(w, 0)], [['m3', 'm4'], [[2, null]]])
  assert.deepEqual(w.differences(), [])
})

vector('a write to a row is sent and applied though its partition was let go of, and the app does not see the row', 2, (w) => {
  filled(w, ['m1'])
  for (const d of [0, 1]) w.step({ do: 'want', d, partition: 'x' })
  w.settle()
  w.step({ do: 'set', d: 0, table: 'm', key: 'm1', col: 'a', value: 3, bad: false })
  // Its own row in a partition it does not hold is seen until it is confirmed.
  w.step(make(0, 'm', 'm2', { partition: 'y' }))
  w.step({ do: 'unwant', d: 0, partition: 'x' })
  assert.deepEqual(rowsOf(w, 0), ['m2'])
  w.settle()
  assert.deepEqual([rowsOf(w, 0), rowsOf(w, 1)], [[], ['m1']])
  assert.equal(w.devices[1]!.visible().m.get('m1')!.a.value, 3)
  assert.deepEqual(w.devices[0]!.told.map(([, v]) => v), ['applied', 'applied'])
  assert.deepEqual(w.differences(), [])
})

test('every file in /vectors is a vector the model makes', () => {
  strays()
})
