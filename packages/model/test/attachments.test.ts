import { test } from 'node:test'
import assert from 'node:assert/strict'
import fc from 'fast-check'
import { expectOf, replay, vectorOf } from '../src/attachment-vectors.ts'
import { broken, PARTS, RESTORE, World, type Step } from '../src/attachments.ts'
import { keeper } from './keep.ts'

const runs = Number(process.env.RUNS ?? 2000)

const device = fc.constantFrom(0, 1, 2)
const attachment = fc.integer({ min: 0, max: 3 })
const key = fc.constantFrom('k', 'j', 'i')
// Most often a little time passes; now and then more than the restore period.
const time = fc.oneof({ weight: 5, arbitrary: fc.integer({ min: 1, max: 2 }) }, { weight: 1, arbitrary: fc.integer({ min: RESTORE, max: RESTORE + 2 }) })
// One step in ten is by someone who lies, or who uses what was not meant for them.
const rarely = <T,>(arb: fc.Arbitrary<T>) => fc.oneof({ weight: 9, arbitrary: fc.constant(undefined) }, { weight: 1, arbitrary: arb })

const part = fc.nat(PARTS - 1)
const which = fc.nat(2)
// A part sent, taken and answered with nothing in between.
const whole = (attachment: number, part: number): Step[] => [{ do: 'send', device: World.owner(attachment), attachment, part }, { do: 'put', which: 0 }, { do: 'report', which: 0 }]
const parts = (a: number, size = PARTS): Step[] => Array.from({ length: size }, (_, part) => whole(a, part)).flat()
const ask = (a: number): Step => ({ do: 'ask', device: World.owner(a), attachment: a })
const complete = (a: number, stops?: boolean): Step => ({ do: 'complete', device: World.owner(a), attachment: a, ...(stops && { stops }) })
const upload = (a: number): Step[] => [ask(a), ...parts(a), complete(a)]

const step: fc.Arbitrary<Step[]> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ do: fc.constant('pass' as const), time }).map((s) => [s]) },
  // A device asks for its own attachment, and now and then for another's, or with a size that is not the file's.
  { weight: 5, arbitrary: fc.tuple(attachment, rarely(device), rarely(fc.constant(PARTS + 1))).map(([a, d, size]) => [{ do: 'ask' as const, device: d ?? World.owner(a), attachment: a, size }]) },
  { weight: 6, arbitrary: fc.tuple(attachment, part).map(([a, p]) => whole(a, p)) },
  { weight: 4, arbitrary: attachment.map(upload) },
  { weight: 5, arbitrary: fc.tuple(attachment, rarely(device), rarely(fc.constant(true)), rarely(fc.constant(true))).map(([a, d, early, stops]) => [{ do: 'complete' as const, device: d ?? World.owner(a), attachment: a, early, stops }]) },
  { weight: 3, arbitrary: fc.tuple(attachment, part, rarely(device), rarely(fc.constant(7))).map(([a, p, d, content]) => [{ do: 'send' as const, device: d ?? World.owner(a), attachment: a, part: p, content }]) },
  { weight: 3, arbitrary: which.map((which) => [{ do: 'put' as const, which }]) },
  { weight: 4, arbitrary: fc.record({ do: fc.constant('report' as const), which, lost: rarely(fc.constant(true)) }).map((s) => [s]) },
  { weight: 1, arbitrary: attachment.map((attachment) => [{ do: 'end' as const, attachment }]) },
  { weight: 6, arbitrary: fc.record({ do: fc.constant('write' as const), device, key, attachment, visibleTo: fc.subarray([0, 1, 2]), size: rarely(fc.constant(PARTS + 2)) }).map((s) => [s]) },
  { weight: 3, arbitrary: key.map((key) => [{ do: 'delete' as const, key }]) },
  { weight: 6, arbitrary: fc.record({ do: fc.constant('read' as const), device, attachment, slow: fc.boolean() }).map((s) => [s]) },
  { weight: 2, arbitrary: which.map((which) => [{ do: 'answer' as const, which }]) },
  { weight: 3, arbitrary: device.map((device) => [{ do: 'connect' as const, device }]) },
  { weight: 2, arbitrary: device.map((device) => [{ do: 'disconnect' as const, device }]) },
  { weight: 5, arbitrary: fc.constant<Step[]>([{ do: 'alarm' }]) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('land' as const), which, lost: fc.boolean() }).map((s) => [s]) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('restore' as const), back: fc.nat(50) }).map((s) => [s]) },
)
const history = fc.array(step, { maxLength: 150, size: 'max' }).map((steps) => steps.flat())

const run = (list: Step[]) => {
  const w = new World()
  for (const s of list) {
    w.step(s)
    assert.deepEqual(w.check(), [], JSON.stringify(s))
  }
  return w
}
/** Every attachment a row is waiting for can still be stored, by the one it was granted to. */
const completes = (w: World) => {
  // What was on its way is lost.
  w.sending = []
  w.reports = []
  for (const [key, row] of [...w.actor.rows]) {
    const id = row.reference.id
    const held = w.actor.attachments.get(id)!
    const device = held.grantedTo
    w.step({ do: 'connect', device })
    // Twice: the first may find that the upload is gone.
    for (let i = 0; i < 2 && held.state !== 'stored'; i++) {
      w.step({ do: 'ask', device, attachment: id, size: held.size })
      for (const s of [...parts(id, held.size), complete(id)]) w.step('device' in s ? { ...s, device } : s)
    }
    assert.equal(w.actor.attachments.get(id)?.state, 'stored', `the attachment row ${key} waits for could not be stored`)
    assert.deepEqual(w.check(), [])
  }
}
const holds = (numRuns = runs) => fc.assert(fc.property(history, (list) => completes(run(list))), { numRuns })

test('whatever happens: a row references only what the actor has, what is stored has its bytes unchanged, a read needs a row, no one connected waits for what is stored, and what a row waits for can still be stored', () => holds())

// Fixed histories. Device 0 made attachment 0, device 1 attachment 1.
const pass = (time: number): Step => ({ do: 'pass', time })
const alarm: Step = { do: 'alarm' }

const { keep, strays } = keeper('attachments/')
const cases: (() => World)[] = []
/** A fixed history, kept as a test vector too: its steps, what the devices were told, and the state it ends in. */
const fixed = (name: string, run: () => World) => {
  cases.push(run)
  test(name, () => {
    const v = vectorOf(name, run())
    assert.deepEqual(expectOf(replay(v)), v.expect)
    keep(v)
  })
}
/** The actor restored to as it was at one of the moments it has been through, which the restore period still holds. */
const restoreTo = (w: World, moment: number) => {
  w.step({ do: 'restore', back: w.history.length - 1 - moment })
  assert.deepEqual(w.actor.snapshot(), w.history[moment]!.state)
}
const connect = (device: number): Step => ({ do: 'connect', device })

fixed('a row is written before its bytes are there, and whoever it is shown to is told to wait', () => {
  const w = run([{ do: 'write', device: 0, key: 'k', attachment: 0, visibleTo: [1] }])
  // Not before the actor has heard of the attachment.
  assert.equal(w.actor.rows.size, 0)
  for (const s of [{ do: 'ask', device: 0, attachment: 0 }, { do: 'write', device: 0, key: 'k', attachment: 0, visibleTo: [1] }, { do: 'read', device: 1, attachment: 0 }] as Step[]) w.step(s)
  assert.equal(w.actor.rows.size, 1)
  assert.deepEqual([w.lastRead?.name, w.lastRead?.pending], [null, true])
  w.step({ do: 'read', device: 2, attachment: 0 })
  assert.deepEqual([w.lastRead?.name, w.lastRead?.pending], [null, false])
  assert.deepEqual([...w.waiting.get(1)!], [0])
  // Told, with nothing asked: the wait is over.
  for (const s of [...parts(0), complete(0)]) w.step(s)
  assert.equal(w.waiting.get(1)!.size, 0)
  w.step({ do: 'read', device: 1, attachment: 0 })
  assert.notEqual(w.lastRead?.name, null)
  return w
})

fixed('a grant no row references ends; one a row waits for stays, and is begun again if storage has ended its upload', () => {
  const w = run([
    { do: 'ask', device: 0, attachment: 0 }, { do: 'ask', device: 1, attachment: 1 },
    { do: 'write', device: 0, key: 'k', attachment: 0, visibleTo: [] },
    ...whole(0, 0),
    pass(RESTORE * 3), alarm,
  ])
  assert.deepEqual([...w.actor.attachments.keys()], [0])
  const before = w.actor.attachments.get(0)!.name
  // The device comes back, and has one part left to send. Storage no longer has the upload.
  for (const s of [ask(0), { do: 'end', attachment: 0 }, ...whole(0, 1)] as Step[]) w.step(s)
  assert.notEqual(w.actor.attachments.get(0)?.name, before)
  for (const s of upload(0)) w.step(s)
  assert.equal(w.actor.attachments.get(0)?.state, 'stored')
  // The row gone, it is released like any other.
  for (const s of [{ do: 'delete', key: 'k' }, pass(2), alarm] as Step[]) w.step(s)
  assert.equal(w.actor.attachments.size, 0)
  return w
})

fixed('an upload is not completed of fewer parts than its size, and the others can still be sent', () => {
  const w = run([ask(0), ...whole(0, 0), { do: 'complete', device: 0, attachment: 0, early: true }])
  assert.equal(w.actor.attachments.get(0)?.state, 'granted')
  assert.equal(w.storage.objects.size, 0)
  for (const s of [...whole(0, 1), complete(0)]) w.step(s)
  assert.equal(w.actor.attachments.get(0)?.state, 'stored')
  return w
})

fixed('a part whose answer was lost is sent again, and the upload is completed with it', () => {
  const w = run([ask(0), ...whole(0, 0).slice(0, 2), { do: 'report', which: 0, lost: true }, ...parts(0), complete(0)])
  assert.equal(w.actor.attachments.get(0)?.state, 'stored')
  return w
})

fixed('an upload completed just before the actor stopped is found, and no part is sent again', () => {
  const w = run([ask(0), ...parts(0), complete(0, true)])
  assert.equal(w.actor.attachments.get(0)?.state, 'granted')
  for (const s of [ask(0), complete(0)]) w.step(s)
  assert.equal(w.actor.attachments.get(0)?.state, 'stored')
  assert.equal(w.actor.released.length, 0)
  return w
})

fixed('an upload completed in a history the actor was restored out of is found by the first part sent to it', () => {
  const w = run([ask(0), { do: 'write', device: 0, key: 'k', attachment: 0, visibleTo: [1] }, ...parts(0), complete(0)])
  restoreTo(w, w.history.findLastIndex((h) => h.state.attachments.get(0)?.state === 'granted'))
  for (const s of [connect(0), ask(0), ...whole(0, 0)]) w.step(s)
  assert.equal(w.actor.attachments.get(0)?.state, 'stored')
  assert.deepEqual(w.check(), [])
  return w
})

fixed('that an upload given up is gone says nothing of the one begun since', () => {
  const w = run([
    ask(0),
    // Both parts find the upload gone, and the answer to one is slow.
    { do: 'send', device: 0, attachment: 0, part: 0 }, { do: 'send', device: 0, attachment: 0, part: 1 },
    { do: 'end', attachment: 0 }, { do: 'put', which: 0 }, { do: 'put', which: 0 }, { do: 'report', which: 0 },
  ])
  const { name } = w.actor.attachments.get(0)!
  w.step({ do: 'report', which: 0 })
  assert.equal(w.actor.attachments.get(0)!.name, name)
  return w
})

fixed('a device away when an attachment was stored asks again when it is back, and one told while it was asking does not wait', () => {
  const shown: Step[] = [{ do: 'ask', device: 0, attachment: 0 }, { do: 'write', device: 0, key: 'k', attachment: 0, visibleTo: [1, 2] }]
  const w = run([...shown, { do: 'read', device: 1, attachment: 0 }, { do: 'disconnect', device: 1 }, { do: 'read', device: 2, attachment: 0, slow: true }, ...parts(0), complete(0), { do: 'answer', which: 0 }])
  assert.deepEqual([...w.waiting.get(1)!], [0])
  assert.equal(w.waiting.get(2)!.size, 0)
  w.step({ do: 'connect', device: 1 })
  assert.equal(w.waiting.get(1)!.size, 0)
  assert.deepEqual(w.check(), [])
  return w
})

fixed('an upload completed in a history the actor was restored out of is deleted when its grant ends', () => {
  const w = run(upload(0))
  restoreTo(w, w.history.findIndex((h) => h.state.attachments.get(0)?.state === 'granted'))
  for (const s of [pass(3), alarm, pass(RESTORE + 1), alarm, { do: 'land', which: 0, lost: false }] as Step[]) w.step(s)
  assert.equal(w.actor.attachments.size, 0)
  assert.equal(w.storage.objects.size, 0)
  return w
})

fixed('a file forwarded is one attachment with two rows, and its bytes stay until neither is left', () => {
  const w = run([
    ...upload(0),
    { do: 'write', device: 0, key: 'k', attachment: 0, visibleTo: [1] },
    // Device 1 was shown it, so it may reference it; device 2 was not.
    { do: 'write', device: 2, key: 'i', attachment: 0, visibleTo: [] },
    { do: 'write', device: 1, key: 'j', attachment: 0, visibleTo: [2] },
    { do: 'delete', key: 'k' },
    pass(RESTORE * 3), alarm, alarm, alarm,
    { do: 'read', device: 2, attachment: 0 },
  ])
  assert.deepEqual([...w.actor.rows.keys()], ['j'])
  assert.equal(w.storage.objects.size, 1)
  assert.notEqual(w.lastRead?.name, null)
  return w
})

fixed('an id alone opens nothing', () => {
  const w = run([...upload(0), { do: 'write', device: 0, key: 'k', attachment: 0, visibleTo: [1] }, { do: 'read', device: 2, attachment: 0 }])
  assert.equal(w.lastRead?.name, null)
  return w
})

fixed('a reference copied after its row was deleted is taken while the attachment is still stored, and rejected once it is released', () => {
  const w = run([...upload(1), { do: 'write', device: 1, key: 'k', attachment: 1, visibleTo: [] }, { do: 'delete', key: 'k' }, pass(1), alarm, { do: 'write', device: 1, key: 'j', attachment: 1, visibleTo: [] }])
  assert.deepEqual([...w.actor.rows.keys()], ['j'])
  for (const s of [{ do: 'delete', key: 'j' }, pass(2), alarm, { do: 'write', device: 1, key: 'i', attachment: 1, visibleTo: [] }] as Step[]) w.step(s)
  assert.equal(w.actor.rows.size, 0)
  // Released, the bytes are still there, and the id is free: the device uploads again, under another name.
  assert.equal(w.storage.objects.size, 1)
  for (const s of [...upload(1), { do: 'write', device: 1, key: 'i', attachment: 1, visibleTo: [] }] as Step[]) w.step(s)
  assert.equal(w.actor.rows.size, 1)
  assert.equal(w.storage.objects.size, 2)
  assert.deepEqual(w.check(), [])
  return w
})

fixed('restored to just before its bytes were deleted, an attachment cannot be referenced', () => {
  // Found by the model: were a released attachment stored again on request, this row would reference bytes that are gone.
  const w = run([...upload(1), pass(2), alarm, pass(RESTORE + 1), alarm, { do: 'land', which: 0, lost: false }])
  // The oldest moment there is: released, and nothing deleted yet.
  restoreTo(w, w.history.findLastIndex((h) => h.at <= w.now - RESTORE))
  assert.equal(w.actor.released.length, 1)
  for (const s of [connect(1), { do: 'write', device: 1, key: 'k', attachment: 1, visibleTo: [] }] as Step[]) w.step(s)
  assert.equal(w.actor.rows.size, 0)
  return w
})

fixed('restored twice, then left alone: the bytes outlast every moment the actor can still be restored to', () => {
  // Stored and referenced, then released. Restored to where it was stored, and a moment later to where it was released.
  const w = run([pass(1), ...upload(0), { do: 'write', device: 0, key: 'k', attachment: 0, visibleTo: [] }, pass(1), { do: 'delete', key: 'k' }, pass(2), alarm])
  assert.equal(w.actor.released.length, 1)
  w.step(pass(RESTORE - 3))
  restoreTo(w, w.history.findLastIndex((h) => h.state.rows.size === 1))
  assert.equal(w.actor.attachments.get(0)?.state, 'stored')
  w.step(pass(1))
  restoreTo(w, w.history.findLastIndex((h) => h.state.released.length === 1))
  // Counted from the release alone it would be deleted now. It is kept for the whole period after the restore.
  for (let i = 0; i <= RESTORE; i++) {
    w.step(alarm)
    assert.equal(w.actor.released.length, 1)
    assert.equal(w.storage.deletes.length, 0)
    w.step(pass(1))
  }
  w.step(alarm)
  assert.deepEqual([w.actor.released.length, w.storage.deletes.length], [0, 1])
  return w
})

fixed('a delete that lands late does not remove an upload made since under the same id', () => {
  const w = run([
    ...upload(0), pass(2), alarm, pass(RESTORE + 1), alarm,
    // The delete is on its way. The device uploads the same id again.
    ...upload(0), { do: 'write', device: 0, key: 'k', attachment: 0, visibleTo: [] },
    { do: 'land', which: 0, lost: false },
  ])
  assert.equal(w.actor.attachments.get(0)?.state, 'stored')
  assert.equal(w.storage.objects.size, 1)
  return w
})

fixed('a part that lands after the upload is complete changes nothing', () => {
  const w = run([ask(0), { do: 'send', device: 0, attachment: 0, part: 0, content: 7 }, ...parts(0).map((s) => (s.do === 'put' ? { ...s, which: 1 } : s)), complete(0), { do: 'put', which: 0 }, { do: 'report', which: 0 }])
  assert.equal(w.actor.attachments.get(0)?.state, 'stored')
  assert.deepEqual([...w.storage.objects.values()], [[World.content(0, 0), World.content(0, 1)]])
  return w
})

/** What was said to the devices, without when. */
const said = (w: World) => w.said.map((s) => [s.to, s.said])

fixed('an id another identity has, or has with another size, is taken', () => {
  const w = run([ask(0), { do: 'ask', device: 1, attachment: 0 }, { do: 'ask', device: 0, attachment: 0, size: PARTS + 1 }, ask(0)])
  assert.deepEqual(said(w), [[0, 'n0'], [1, 'taken'], [0, 'taken'], [0, 'n0']])
  for (const s of [...parts(0), complete(0), { do: 'ask', device: 1, attachment: 0 }] as Step[]) w.step(s)
  assert.deepEqual(said(w).at(-1), [1, 'taken'])
  return w
})

fixed('only the one an attachment is granted to can send its parts or complete it', () => {
  const w = run([ask(0), { do: 'send', device: 1, attachment: 0, part: 0, content: 7 }, ...parts(0), { do: 'complete', device: 1, attachment: 0 }])
  assert.deepEqual(said(w), [[0, 'n0'], [1, 404], [0, 204], [0, 204], [1, 404]])
  assert.equal(w.actor.attachments.get(0)?.state, 'granted')
  w.step(complete(0))
  assert.deepEqual([...w.storage.objects.values()], [[World.content(0, 0), World.content(0, 1)]])
  return w
})

fixed('a mark that is not of the part storage has completes nothing, and the upload is begun again', () => {
  const w = run([
    ask(0), ...parts(0),
    // Sent again with other bytes, and the answer is lost: the mark the device has is of what was there before.
    { do: 'send', device: 0, attachment: 0, part: 0, content: 7 }, { do: 'put', which: 0 }, { do: 'report', which: 0, lost: true },
    complete(0), ask(0),
  ])
  assert.deepEqual(said(w).slice(-2), [[0, 409], [0, 'n1']])
  assert.equal(w.storage.objects.size, 0)
  for (const s of [...parts(0), complete(0)]) w.step(s)
  assert.equal(w.actor.attachments.get(0)?.state, 'stored')
  return w
})

fixed('a reference with another size, or to an attachment its writer was never shown, is rejected', () => {
  const w = run([
    ask(0),
    { do: 'write', device: 0, key: 'k', attachment: 0, visibleTo: [], size: PARTS + 1 },
    { do: 'write', device: 1, key: 'j', attachment: 0, visibleTo: [] },
    { do: 'write', device: 0, key: 'k', attachment: 0, visibleTo: [1] },
    // Shown it now, device 1 may reference it, though no byte of it is there.
    { do: 'write', device: 1, key: 'j', attachment: 0, visibleTo: [] },
  ])
  assert.deepEqual(said(w), [[0, 'n0'], [0, 'rejected'], [1, 'rejected'], [0, 'applied'], [1, 'applied']])
  return w
})

fixed('what is stored is asked for no more, and takes no part and no completing', () => {
  const w = run([...upload(0), ask(0), { do: 'send', device: 0, attachment: 0, part: 0, content: 7 }, complete(0)])
  assert.deepEqual(said(w).slice(-3), [[0, 'stored'], [0, 409], [0, 409]])
  assert.deepEqual([...w.storage.objects.values()], [[World.content(0, 0), World.content(0, 1)]])
  return w
})

test('every file in /vectors/attachments is a vector the model makes', () => strays())

test('each rule, broken on purpose, is noticed', () => {
  for (const rule of Object.keys(broken) as (keyof typeof broken)[]) {
    broken[rule] = true
    try {
      assert.throws(() => {
        for (const run of cases) run()
        holds(20000)
      }, `breaking ${rule} went unnoticed`)
    } finally {
      broken[rule] = false
    }
  }
})
