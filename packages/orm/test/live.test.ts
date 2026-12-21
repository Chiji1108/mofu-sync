import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { notes, open } from '../../../examples/notes/generated/mofu.ts'
import { sql, type Snapshot } from '../src/index.ts'
import { sqlite } from '../src/node.ts'

async function replica(t: TestContext) {
  const database = sqlite()
  let reads = 0
  let active = 0
  const db = await open({
    database: {
      ...database,
      committed(changed) {
        const stop = database.committed(changed)
        active++
        return () => {
          active--
          stop()
        }
      },
      readTransaction(run) {
        reads++
        return database.readTransaction!(run)
      },
    },
  })
  t.after(async () => {
    db.close()
    await database.close()
  })
  const home = db.notebook('home')
  await home.insert(notes, { id: 'a', title: 'Tea', preview: new Uint8Array([0, 255]) })
  await db.notebook('away').insert(notes, { id: 'b', title: 'Coffee' })
  return { db, home, reads: () => reads, active: () => active }
}

async function ready<T>(value: { current: Snapshot<T> }) {
  const end = Date.now() + 2_000
  while (value.current.state === 'loading') {
    if (Date.now() > end) throw new Error('Query never resolved')
    await delay(1)
  }
  if (value.current.state === 'error') throw value.current.error
  return value.current.value
}

test('equivalent live queries share only active reads in one open file, including concurrent mounts', async (t) => {
  const { db, home, active, reads } = await replica(t)
  const one = home.from(notes).where({ starred: false }).watch()
  const two = db.notebook('home').from(notes).where(notes.c.starred.eq(false)).watch()
  assert.equal(active(), 0)
  const stopOne = one.subscribe(() => {})
  const stopTwo = two.subscribe(() => {})
  assert.equal(active(), 1)
  assert.deepEqual((await ready(one)).map(n => n.title), ['Tea'])
  assert.strictEqual(await ready(two), await ready(one))
  assert.equal(reads(), 1)
  const again = home.from(notes).where({ starred: false }).watch()
  assert.strictEqual(again.current, one.current)
  assert.strictEqual(again.subscribe, one.subscribe)
  const other = db.notebook('away').from(notes).where({ starred: false }).watch()
  assert.equal(other.current.state, 'loading')
  const stopOther = other.subscribe(() => {})
  assert.deepEqual((await ready(other)).map(n => n.title), ['Coffee'])
  assert.equal(active(), 2)
  const second = await replica(t)
  const separate = second.home.from(notes).where({ starred: false }).watch()
  assert.equal(separate.current.state, 'loading')
  stopOne()
  stopOne()
  assert.equal(active(), 2)
  stopTwo()
  assert.equal(active(), 1)
  assert.equal(again.current.state, 'loading')
  stopOther()
  assert.equal(active(), 0)
  await home.from(notes).where({ id: 'a' }).update({ title: 'New' })
  const later = again.subscribe(() => {})
  assert.deepEqual((await ready(again)).map(n => n.title), ['New'])
  assert.equal(active(), 1)
  db.close()
  assert.equal(active(), 0)
  assert.equal(again.current.state, 'loading')
  assert.throws(() => one.subscribe(() => {}), /closed/)
  later()
})

test('watch keys copy blobs and distinguish binary, text, null and numeric parameters', async (t) => {
  const { home, active } = await replica(t)
  const buffer = new Uint8Array([0, 255])
  const blob = home.from(notes).where({ preview: buffer }).watch()
  buffer.fill(1)
  const same = home.from(notes).where({ preview: new Uint8Array([0, 255]) }).watch()
  const different = home.from(notes).where({ preview: null }).watch()
  for (const rows of [blob, same, different]) t.after(rows.subscribe(() => {}))
  assert.equal((await ready(blob)).length, 1)
  assert.equal((await ready(same)).length, 1)
  assert.equal((await ready(different)).length, 0)
  assert.equal(active(), 2)
  for (const value of [null, '00ff', new Uint8Array([0, 255]), '1', 1]) {
    const result = home.from(notes).select({ value: sql`${value}` }).watch()
    t.after(result.subscribe(() => {}))
    assert.deepEqual((await ready(result))[0]?.value, value)
  }
  assert.equal(active(), 7)
})

test('identical SQL shares work across projection aliases, independent decoders and cardinalities', async (t) => {
  const { home, active } = await replica(t)
  const q = home.from(notes)
  const a = q.select({ title: notes.c.title }).watch()
  const b = q.select({ label: notes.c.title }).watch()
  const c = q.select({ value: sql<string>`title`.map(v => v.toLowerCase()) }).watch()
  const d = q.select({ value: sql<string>`title`.map(v => v.toUpperCase()) }).watch()
  const e = q.select({ value: sql<string>`title`.map(() => { throw new Error('invalid') }) }).watch()
  for (const rows of [a, b, c, d, e]) t.after(rows.subscribe(() => {}))
  assert.deepEqual(await ready(a), [{ title: 'Tea' }])
  assert.deepEqual(await ready(b), [{ label: 'Tea' }])
  assert.deepEqual(await ready(c), [{ value: 'tea' }])
  assert.deepEqual(await ready(d), [{ value: 'TEA' }])
  await assert.rejects(ready(e), /invalid/)
  assert.equal(active(), 2)
  const list = q.limit(1).watch()
  const single = q.watchFirst()
  const count = q.watchCount()
  const missing = q.limit(0).watchFirst()
  for (const result of [list, single, count, missing]) t.after(result.subscribe(() => {}))
  assert.deepEqual(await ready(single), (await ready(list))[0])
  assert.strictEqual(home.from(notes).watchFirst().current, single.current)
  assert.notStrictEqual(single.current, list.current)
  assert.equal(await ready(count), 1)
  assert.equal(await ready(missing), undefined)
  assert.equal(active(), 5)
})

test('closing clears a mounted view, even without a subsequent render from its parent', async (t) => {
  const { home, db } = await replica(t)
  const query = home.from(notes).watch()
  const request = home.request(tx => tx.from(notes).count()).watch()
  const reads: string[] = []
  const counts: string[] = []
  t.after(query.subscribe(() => reads.push(query.current.state)))
  t.after(request.subscribe(() => counts.push(request.current.state)))
  await ready(query)
  await ready(request)
  db.close()
  db.close()
  assert.deepEqual(reads, ['ready', 'loading'])
  assert.deepEqual(counts, ['ready', 'loading'])
})
