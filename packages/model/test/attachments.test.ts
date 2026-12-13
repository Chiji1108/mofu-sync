import { test } from 'node:test'
import assert from 'node:assert/strict'
import fc from 'fast-check'
import { broken, RESTORE, World, type Step } from '../src/attachments.ts'

const runs = Number(process.env.RUNS ?? 2000)

const device = fc.constantFrom(0, 1, 2)
const attachment = fc.integer({ min: 0, max: 3 })
const key = fc.constantFrom('k', 'j', 'i')
// Most often a little time passes; now and then more than the restore period.
const time = fc.oneof({ weight: 5, arbitrary: fc.integer({ min: 1, max: 2 }) }, { weight: 1, arbitrary: fc.integer({ min: RESTORE, max: RESTORE + 2 }) })
// One step in ten is by someone who lies, or who uses what was not meant for them.
const rarely = <T,>(arb: fc.Arbitrary<T>) => fc.option(arb, { freq: 10, nil: undefined })

const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ do: fc.constant('pass' as const), time }) },
  // A device asks for its own attachment, and now and then for another's, or with a hash that is not the file's.
  { weight: 4, arbitrary: fc.tuple(attachment, rarely(device), rarely(fc.constant(true))).map(([a, d, liar]) => ({ do: 'ask' as const, device: d ?? World.owner(a), attachment: a, liar })) },
  { weight: 4, arbitrary: fc.record({ do: fc.constant('send' as const), attachment, content: rarely(fc.constant(7)) }) },
  { weight: 4, arbitrary: fc.record({ do: fc.constant('done' as const), attachment }) },
  { weight: 6, arbitrary: fc.record({ do: fc.constant('write' as const), device, key, attachment, visibleTo: fc.subarray([0, 1, 2]), hash: rarely(fc.constant(999)) }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constant('delete' as const), key }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constant('read' as const), device, attachment }) },
  { weight: 5, arbitrary: fc.constant({ do: 'alarm' as const }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('land' as const), which: fc.nat(2), lost: fc.boolean() }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('restore' as const), back: fc.nat(50) }) },
)
const history = fc.array(step, { maxLength: 150, size: 'max' })

const run = (list: Step[]) => {
  const w = new World()
  for (const s of list) {
    w.step(s)
    assert.deepEqual(w.check(), [], JSON.stringify(s))
  }
  return w
}
const holds = (numRuns = runs) => fc.assert(fc.property(history, (list) => void run(list)), { numRuns })

test('whatever happens: a row references only what is stored, what is stored has its bytes unchanged, and a read needs a row', () => holds())

// Fixed histories. Device 0 made attachment 0, device 1 attachment 1.
const upload = (a: number): Step[] => [{ do: 'ask', device: World.owner(a), attachment: a }, { do: 'send', attachment: a }, { do: 'done', attachment: a }]
const pass = (time: number): Step => ({ do: 'pass', time })
const alarm: Step = { do: 'alarm' }

const cases: (() => void)[] = []
const fixed = (name: string, run: () => void) => {
  cases.push(run)
  test(name, run)
}

fixed('a reference is written only once the bytes are stored', () => {
  const w = run([{ do: 'ask', device: 0, attachment: 0 }, { do: 'write', device: 0, key: 'k', attachment: 0, visibleTo: [] }])
  assert.equal(w.actor.rows.size, 0)
  for (const s of [{ do: 'send', attachment: 0 }, { do: 'done', attachment: 0 }, { do: 'write', device: 0, key: 'k', attachment: 0, visibleTo: [] }] as Step[]) w.step(s)
  assert.equal(w.actor.rows.size, 1)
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
})

fixed('an id alone opens nothing', () => {
  const w = run([...upload(0), { do: 'write', device: 0, key: 'k', attachment: 0, visibleTo: [1] }, { do: 'read', device: 2, attachment: 0 }])
  assert.equal(w.lastRead?.name, null)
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
})

fixed('restored to just before its bytes were deleted, an attachment cannot be referenced', () => {
  // Found by the model: were a released attachment stored again on request, this row would reference bytes that are gone.
  const w = run([...upload(1), pass(2), alarm, pass(RESTORE + 1), alarm, { do: 'land', which: 0, lost: false }, { do: 'restore', back: 0 }, { do: 'write', device: 1, key: 'k', attachment: 1, visibleTo: [] }] as Step[])
  assert.equal(w.actor.rows.size, 0)
})

fixed('restored twice, then left alone: the bytes outlast every moment the actor can still be restored to', () => {
  // Stored and referenced, then released. Restored to where it was stored, and a moment later to where it was released.
  const w = run([pass(1), ...upload(0), { do: 'write', device: 0, key: 'k', attachment: 0, visibleTo: [] }, pass(1), { do: 'delete', key: 'k' }, pass(2), alarm])
  assert.equal(w.actor.released.length, 1)
  const restore = (to: number) => {
    w.actor.restore(w.history[to]!.state)
    w.restoredAt = w.now
    w.history.push({ at: w.now, state: w.actor.snapshot() })
  }
  w.step(pass(RESTORE - 2))
  restore(w.history.findLastIndex((h) => h.state.rows.size === 1))
  assert.equal(w.actor.attachments.get(0)?.state, 'stored')
  w.step(pass(1))
  restore(w.history.findLastIndex((h) => h.state.released.length === 1))
  // Counted from the release alone it would be deleted now. It is kept for the whole period after the restore.
  for (let i = 0; i <= RESTORE; i++) {
    w.step(alarm)
    assert.equal(w.actor.released.length, 1)
    assert.equal(w.storage.deletes.length, 0)
    w.step(pass(1))
  }
  w.step(alarm)
  assert.deepEqual([w.actor.released.length, w.storage.deletes.length], [0, 1])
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
})

fixed('a URL used again after the upload is complete changes nothing', () => {
  const w = run([...upload(0), { do: 'write', device: 0, key: 'k', attachment: 0, visibleTo: [] }, { do: 'send', attachment: 0, content: 7 }])
  assert.deepEqual([...w.storage.objects.values()], [World.content(0)])
})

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
