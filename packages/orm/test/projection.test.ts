import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { notes, open, preferences } from '../../../examples/notes/generated/mofu.ts'
import { avg, countDistinct, countRows, countValues, max, min, sum } from '../src/index.ts'

test('grouped aggregates project only selected columns and sort on the result before applying the limit', async () => {
  await using db = await open(':memory:')
  const home = db.notebook('home')
  const { starred, title, views, rating } = notes.c
  const fields = { count: countRows(), total: sum(views), mean: avg(rating), label: min(title), highest: max(rating) }
  const summary = home.from(notes).select(fields)
  assert.deepEqual(await summary.first(), { count: 0, total: null, mean: null, label: null, highest: null })
  await home.insertMany(notes, [
    { id: 'a', title: 'Tea', views: 3, rating: 2, starred: true },
    { id: 'b', title: 'Espresso', views: 5, rating: 4, starred: true },
    { id: 'c', title: 'Milk', views: 1 },
    { id: 'd', title: 'Milk', views: 0 },
  ])
  await db.notebook('away').insert(notes, { id: 'e', title: 'Not here', views: 17, rating: 1 })
  assert.deepEqual(await summary.first(), { count: 4, total: 9, mean: 3, label: 'Espresso', highest: 4 })
  const grouped = home.from(notes).select({
    starred,
    ...fields,
    rated: countValues(rating),
    seen: countRows(views.gt(0)),
    kinds: countDistinct(title),
  }).groupBy(starred).orderBy('total', 'desc')
  assert.deepEqual(await grouped.all(), [
    { starred: true, count: 2, total: 8, mean: 3, label: 'Espresso', highest: 4, rated: 2, seen: 2, kinds: 2 },
    { starred: false, count: 2, total: 1, mean: null, label: 'Milk', highest: null, rated: 0, seen: 1, kinds: 1 },
  ])
  assert.equal((await grouped.limit(1, 1).first())!.starred, false)
  assert.equal((await grouped.limit(0).all()).length, 0)
  const top = await home.from(notes).select({ title, views }).orderBy('views', 'desc').perGroup(1, starred).all()
  assert.deepEqual(top.map(r => r.views).sort(), [1, 5])
  const ambiguous = home.from(notes).select({ title, total: sum(views) })
  await assert.rejects(ambiguous.all(), /title.*groupBy/)
  await assert.rejects(ambiguous.groupBy(starred).all(), /title.*groupBy/)
  if (false) {
    // @ts-expect-error The projected name must exist.
    grouped.orderBy('views')
    // @ts-expect-error A title cannot be summed.
    sum(title)
    // @ts-expect-error A boolean cannot be averaged.
    avg(starred)
    // @ts-expect-error Can't aggregate a different table.
    home.from(notes).select({ other: min(preferences.c.value) })
    // @ts-expect-error SUM of an empty set is nullable.
    const total: number = (await summary.first())!.total
  }
})

test('an inline aggregate keeps its current snapshot across renders and follows local commits', async () => {
  await using db = await open(':memory:')
  const home = db.notebook('home')
  const select = () => home.from(notes).select({ starred: notes.c.starred, views: sum(notes.c.views) })
    .groupBy(notes.c.starred)
  const live = select().watch()
  const stop = live.subscribe(() => {})
  try {
    await home.insert(notes, { id: '1', title: 'Tea', views: 3 })
    const until = Date.now() + 3_000
    while (live.current.state !== 'ready' || live.current.value[0]?.views !== 3) {
      if (Date.now() > until) throw new Error('Expected a grouped update')
      await delay(5)
    }
    assert.strictEqual(live.current, select().watch().current)
    const other = home.from(notes).select({ starred: notes.c.starred, total: sum(notes.c.views) })
      .groupBy(notes.c.starred).watch()
    assert.strictEqual(other.subscribe, live.subscribe)
    assert.deepEqual(other.current, { state: 'ready', value: [{ starred: false, total: 3 }] })
    assert.deepEqual(live.current, { state: 'ready', value: [{ starred: false, views: 3 }] })
  } finally {
    stop()
  }
})
