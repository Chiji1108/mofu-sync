import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { comments, notes, open, preferences, queries } from '../../../examples/notes/generated/mofu.ts'
import { open as calendar, DayID, days, PatternID, queries as scheduling } from '../../../examples/calendar/generated/mofu.ts'
import { dateOnly, instant, timeOnly, type DateOnly, type Snapshot } from '../src/index.ts'
import { bind, bytes, decode, integer, mutation } from '../src/sql.ts'

async function waitFor<T>(live: { current: Snapshot<T> }, ready: (v: T) => boolean) {
  const until = Date.now() + 3_000
  for (;;) {
    const state = live.current
    if (state.state === 'error') throw state.error
    if (state.state === 'ready' && ready(state.value)) return state.value
    if (Date.now() > until) throw new Error('Timed out observing SQL')
    await delay(5)
  }
}

test('generated SQL shares live rows and typed bindings, keeps first() separate and injects the actor on every source', async t => {
  await using db = await open(':memory:')
  const home = db.notebook('home')
  const away = db.notebook('away')
  await home.insert(notes, { id: 'tea', title: 'Tea' })
  await away.insert(comments, { id: 'cross', note: 'tea', body: 'Private' })
  const options = { minimum: 0, limit: 5 }
  const stats = queries.noteStats(home, options)
  const source = stats.watch()
  const one = stats.watchFirst()
  const stop = source.subscribe(() => {})
  const stopOne = one.subscribe(() => {})
  t.after(() => { stop(); stopOne() })
  const again = queries.noteStats(db.notebook('home'), options).watch()
  assert.strictEqual(source.subscribe, again.subscribe)
  assert.notEqual(source.subscribe, queries.noteStats(away, options).watch().subscribe)
  assert.notEqual(source.subscribe, queries.noteStats(home, { ...options, minimum: 1 }).watch().subscribe)
  assert.deepEqual(await waitFor(source, () => true), [])
  assert.equal(await waitFor(one, () => true), undefined)
  assert.equal(await stats.first(), undefined)
  await home.transaction(async tx => {
    await tx.insert(comments, { id: 'greeting', note: 'tea', body: 'Hello' })
    assert.equal((await queries.noteStats(tx, options).first())?.replies, 1)
  })
  assert.equal((await queries.byTitle(home, { term: null }).all()).length, 1)
  assert.equal((await queries.byTitle(home, { term: 'Coffee' }).all()).length, 0)
  assert.equal((await queries.byTitle(home, { term: 'Tea' }).first())?.rating, null)
  const row = { id: 'tea', title: 'Tea', replies: 1 }
  const expected = await waitFor(source, value => value.length === 1)
  assert.deepEqual(expected, [row])
  assert.deepEqual(await waitFor(one, value => value?.id === 'tea'), row)
  assert.strictEqual(again.current, source.current)
  const previous = source.current
  await queries.savePreference(db, { id: 1, value: 'light' })
  assert.strictEqual(source.current, previous)
  await db.sql("UPDATE notes SET title='Coffee' WHERE id='tea'")
  await waitFor(source, rows => rows[0]?.title === 'Coffee')
  const snapshot = home.request(async reader => ({
    rows: await queries.noteStats.read(reader, options),
    note: await reader.find(notes, 'tea'),
    buckets: await queries.viewBuckets.read(reader, { through: 2 }),
  }))
  const result = await snapshot.get()
  assert.equal(result.rows[0]?.title, result.note?.title)
  assert.deepEqual(result.buckets.map(b => b.total), [1, 0, 0])
  assert.deepEqual(await queries.noteStats(away, options).all(), [])
  assert.deepEqual(await queries.viewBuckets(away, { through: 1 }).all(), [{ bucket: 0, total: 0 }, { bucket: 1, total: 0 }])
  assert.throws(() => queries.noteStats(home, { minimum: NaN, limit: 1 }), /integer|counter/)
  if (false) {
    // @ts-expect-error An actor query needs an actor.
    queries.noteStats(db, options)
    // @ts-expect-error A database query cannot inherit an actor.
    queries.settings(home)
    // @ts-expect-error limit is required.
    queries.noteStats(home, { minimum: 1 })
    // @ts-expect-error Nullable parameters are explicit, not omitted.
    queries.byTitle(home, {})
    // @ts-expect-error integers do not accept strings.
    queries.noteStats(home, { minimum: 0, limit: '1' })
    // @ts-expect-error The field is a number.
    const wrong: string = result.rows[0]!.replies
    // @ts-expect-error The SELECT only returns the named fields.
    result.rows[0]!.views
    // @ts-expect-error Scoped mutations cannot silently touch the whole file.
    await queries.savePreference(home, { id: 1, value: 'dark' })
  }
})

test('RETURNING, upsert and non-returning mutations compose with ordinary operations and decode before commit', async () => {
  await using db = await open(':memory:')
  await db.transaction(async tx => {
    const light = await queries.savePreference(tx, { id: 1, value: 'light' })
    assert.deepEqual(light, [{ id: 1, value: 'light' }])
    await queries.savePreference(tx, { id: 1, value: 'dark' })
    assert.equal((await tx.find(preferences, 1))!.value, 'dark')
    assert.equal((await queries.settings(tx).first())!.value, 'dark')
  })
  const invalid = mutation({
    sql: 'UPDATE preferences SET value=? RETURNING value',
    bind: (value: string) => [value],
    result: rows => rows.map(row => decode(integer, row.value, false)),
  })
  await assert.rejects(invalid(db, 'new'), /integer/)
  await assert.rejects(db.transaction(async tx => {
    await queries.removePreference(tx, { id: 1 })
    await queries.savePreference(tx, { id: 2, value: '' })
  }), /minLength/)
  assert.deepEqual(await queries.settings(db).all(), [{ id: 1, value: 'dark' }])
  assert.equal(await queries.removePreference(db, { id: 1 }), undefined)
  assert.deepEqual(await queries.settings(db).all(), [])
  assert.throws(() => decode(integer, null, false), /NULL/)
  assert.equal(decode(integer, null, true), null)
  const mutable = Buffer.from('foo')
  const stable = bind(bytes, mutable, false)
  mutable[0] = 42
  assert.deepEqual(stable, new Uint8Array(Buffer.from('foo')))
})

test('inferred ids, references, optional fields and dates use the original column codecs', async () => {
  await using db = await calendar(':memory:')
  const home = db.account('home')
  const start = dateOnly('2026-03-01')
  const end = dateOnly('2026-03-31')
  const id = DayID('a')
  const date = dateOnly('2026-03-15')
  const reminder = timeOnly('10:00:00')
  await home.insert(days, { id, date, reminder, updatedAt: instant(0) })
  const row = await scheduling.agenda(home, { start, end }).first()
  assert.deepEqual(row, { id, date, reminder, pattern: null })
  assert.throws(() => scheduling.agenda(home, { start: '2026-02-30' as DateOnly, end }), /date/)
  await using other = await open(':memory:')
  const notebook = other.notebook('home')
  assert.throws(() => scheduling.agenda(notebook as unknown as typeof home, { start, end }), /account scope/)
  if (false) {
    // @ts-expect-error Dates are not plain strings.
    scheduling.agenda(home, { start: '2026-03-01', end })
    // @ts-expect-error A notebook is not an account.
    scheduling.agenda(notebook, { start, end })
    // @ts-expect-error The id belongs to the day.
    const wrong: PatternID = (await scheduling.agenda(home, { start, end }).first())!.id
    // @ts-expect-error A calendar date is not a number.
    const wrongDate: number = (await scheduling.agenda(home, { start, end }).first())!.date
  }
})

test('SQL collections keep one binding, copy mutable inputs and observe only the selected actor', async t => {
  const db = await open(':memory:')
  t.after(() => db.close())
  const home = db.notebook('home')
  const other = db.notebook('other')
  const special = `tea" 🍵 ') OR 1 --`
  await home.insertMany(notes, [{ id: special, title: 'Tea' }, { id: 'missing', title: 'Coffee' }])
  await other.insert(notes, { id: 'other', title: 'Café' })
  const ids = [special, 'other', ...Array<string>(50_000).fill('later')]
  const selection = queries.pickedNotes(home, { ids, minimum: 0, maximum: 3 })
  ids[0] = 'missing'
  assert.deepEqual((await selection.all()).map(r => r.title), ['Tea'])
  const trace = await home.profile(reader => queries.pickedNotes.read(reader, { ids, minimum: 0, maximum: 3 }))
  assert.equal(trace.statements[0]!.parameterCount, 4)
  assert.deepEqual(trace.value.map(r => r.title), ['Coffee'])
  const live = selection.watch()
  t.after(live.subscribe(() => {}))
  await waitFor(live, rows => rows.length === 1)
  await home.insert(notes, { id: 'later', title: 'Jasmine', views: 4 })
  await home.byKey(notes, 'later').update({ views: 3 })
  assert.deepEqual((await waitFor(live, rows => rows.length === 2)).map(r => r.title), ['Jasmine', 'Tea'])
  assert.throws(() => queries.pickedNotes(home, { ids: ['a\0b'], minimum: 0, maximum: 1 }), /NUL/)
  assert.throws(() => queries.pickedNotes(home, { ids: ['\ud800'], minimum: 0, maximum: 1 }), /Unicode/)
  // @ts-expect-error IN takes a list, not a single id
  assert.throws(() => queries.pickedNotes(home, { ids: 'a', minimum: 0, maximum: 1 }), /array/)
  // @ts-expect-error ids are strings
  assert.throws(() => queries.pickedNotes(home, { ids: [1], minimum: 0, maximum: 1 }), /text/)
})

test('checked SQL binds the actor at execution and notifies only on a successful commit', async t => {
  await using db = await open(':memory:')
  const home = db.notebook('home')
  const other = db.notebook('HOME')
  await home.insert(notes, { id: 'a', title: 'Tea', draft: 'Private' })
  await other.insert(notes, { id: 'b', title: 'Coffee' })
  await db.insert(notes, { id: 'c', title: 'Milk' })
  const ids = ['b', 'a', 'c']
  const live = home.byKey(notes, 'a').watchFirst()
  const stop = live.subscribe(() => {})
  t.after(stop)
  assert.equal((await waitFor(live, row => row !== undefined))?.starred, false)
  const before = live.current
  // @ts-expect-error A mutation annotated with @actor needs a scope, even inside a transaction.
  await assert.rejects(queries.markNotes(db, { starred: true, ids }), /notebook scope/)
  await assert.rejects(home.transaction(async tx => {
    const marked = await queries.markNotes(tx, { starred: true, ids })
    assert.deepEqual(marked, [{ id: 'a', starred: true }])
    assert.equal((await tx.find(notes, 'a'))?.starred, true)
    await queries.deleteNotes(tx, { ids })
    assert.equal(await tx.find(notes, 'a'), undefined)
    throw Error('cancel')
  }), /cancel/)
  assert.equal((await home.find(notes, 'a'))?.starred, false)
  assert.strictEqual(live.current, before)
  await home.transaction(async tx => {
    await queries.markNotes(tx, { ids, starred: true })
  })
  assert.equal((await waitFor(live, row => row?.starred === true))?.draft, 'Private')
  await queries.deleteNotes(home, { ids })
  assert.equal(await waitFor(live, row => row === undefined), undefined)
  assert.equal((await other.find(notes, 'b'))?.starred, false)
  assert.equal((await db.find(notes, 'c'))?.starred, false)
})
