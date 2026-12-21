import assert from 'node:assert/strict'
import { test } from 'node:test'
import { notes, open, preferences, reactions, type NotesRow } from '../../../examples/notes/generated/mofu.ts'
import { open as calendar, days, DayID, PatternID } from '../../../examples/calendar/generated/mofu.ts'
import { add } from '../src/index.ts'

test('primary keys use the logical type and exclude only the current actor', async () => {
  await using db = await open(':memory:')
  const home = db.notebook('home')
  const away = db.notebook('away')
  const tea: NotesRow = await home.insert(notes, { id: 'tea', title: 'Tea' })
  assert.equal(tea.notebook, 'home')
  assert.equal(tea.starred, false)
  assert.deepEqual(await home.find(notes, 'tea'), tea)
  assert.deepEqual(await home.find(notes, { id: 'tea' }), tea)
  assert.deepEqual(await db.find(notes, 'tea'), tea)
  assert.equal(await away.find(notes, 'tea'), undefined)
  assert.equal(await home.insert(notes, { id: 'tea', title: 'lost' }, { onConflict: 'ignore' }), undefined)
  assert.deepEqual(await home.request(reader => reader.find(notes, 'tea')).get(), tea)
  assert.equal(await db.find(preferences, 0), undefined)
  const key = { comment: '1', author: 'me' }
  assert.equal(await home.find(reactions, key), undefined)
  assert.throws(() => home.byKey(reactions, { comment: '1' } as typeof key), /complete primary key/)
  assert.throws(() => db.byKey(notes, { id: 'tea', title: 'Tea' } as { id: string }), /complete primary key/)
  await using schedule = await calendar(':memory:')
  const account = schedule.account('one')
  assert.equal(await account.find(days, DayID('wed')), undefined)
  if (false) {
    // @ts-expect-error Wrong id domain.
    await account.find(days, PatternID('early'))
    // @ts-expect-error Generated keys are typed.
    await db.find(notes, 1)
    // @ts-expect-error The composite key needs both fields.
    await home.find(reactions, '1')
    // @ts-expect-error An object must also be complete.
    await home.find(reactions, { comment: '1' })
    // @ts-expect-error The scope only knows notebook tables.
    await home.find(preferences, 1)
    // @ts-expect-error Every insert must provide all required columns.
    await home.upsertMany(notes, [{ id: 'tea' }])
  }
})

test('upsert changes supplied columns only, protects scope and skips unchanged rows', async () => {
  await using db = await open(':memory:')
  const home = db.notebook('home')
  const away = db.notebook('away')
  const first = await home.upsert(notes, {
    id: 'one', title: 'First', views: 4, draft: 'private', starred: true, preview: new Uint8Array([255]),
  })
  const second = await home.upsert(notes, { id: 'one', title: 'Second' })
  assert.deepEqual(second, { ...first, title: 'Second' })
  const count = async () => Number((await db.sql`SELECT revision FROM mofu_versions WHERE name='notes'`)[0]!.revision)
  const before = await count()
  assert.deepEqual(await home.upsert(notes, { id: 'one', title: 'Second' }), second)
  assert.deepEqual(await home.byKey(notes, 'one').update({ starred: true, views: add(0) }, { returning: true }), [])
  assert.equal(await count(), before)
  await assert.rejects(away.upsert(notes, { id: 'one', title: 'Elsewhere' }), /actor/)
  await assert.rejects(db.upsert(notes, { id: 'one', title: 'No scope' }), /actor/)
  await assert.rejects(away.upsert(notes, { id: 'two', title: 'Mismatch', notebook: 'home' }), /actor/)
  assert.equal(await away.find(notes, 'one'), undefined)
  assert.deepEqual(await home.find(notes, 'one'), second)
  const changed = await home.byKey(notes, 'one').update({ views: add(1), draft: null }, { returning: true })
  assert.deepEqual(changed, [{ ...second, views: 5, draft: null }])
  assert.deepEqual(await away.byKey(notes, 'one').delete({ returning: true }), [])
  assert.deepEqual(await home.byKey(notes, 'one').delete({ returning: true }), changed)
  assert.equal(await home.find(notes, 'one'), undefined)
})

test('bulk writes keep input order, handle mixed shapes and roll back rows and outbox together', async () => {
  await using db = await open(':memory:')
  const home = db.notebook('home')
  const next = [{ id: 'z', title: 'Z' }, { id: 'a', title: 'A', draft: 'mine', rating: 3.5 }]
  assert.deepEqual(await home.insertMany(notes, []), [])
  assert.deepEqual((await home.insertMany(notes, next)).map(row => row.id), ['z', 'a'])
  const queued = () => db.sql('SELECT * FROM mofu_outbox ORDER BY seq')
  const before = await queued()
  assert.equal(before.length, 2)
  await assert.rejects(home.insertMany(notes, [{ id: 'b', title: 'B' }, ...next]), /UNIQUE/)
  assert.equal(await home.find(notes, 'b'), undefined)
  assert.deepEqual(await queued(), before)
  const other = db.notebook('other')
  await assert.rejects(other.upsertMany(notes, [{ id: 'x', title: 'X' }, ...next]), /actor/)
  assert.equal(await other.from(notes).count(), 0)
  const result = await home.atomic(tx => tx.upsertMany(notes, [
    { id: 'a', title: 'Apple' },
    { id: 'c', title: 'Coffee' },
    { id: 'a', title: 'Cake', rating: null },
  ]))
  assert.deepEqual(result.map(row => [row.title, row.draft, row.rating]), [
    ['Apple', 'mine', 3.5], ['Coffee', null, null], ['Cake', 'mine', null],
  ])
  assert.deepEqual((await queued()).slice(2).map(row => JSON.parse(String(row.op)).atomic), [3, 3, 3])
  const prefs = Array.from({ length: 2000 }, (_, id) => ({ id, value: String(id) }))
  assert.deepEqual(await db.insertMany(preferences, prefs), prefs)
  assert.deepEqual(await db.upsertMany(preferences, prefs), prefs)
})

test('SQLite assigns a local rowid for omitted keys and preserves explicit keys in mixed batches', async () => {
  await using db = await open(':memory:')
  const first = await db.insert(preferences, { value: 'light' })
  const saved = await db.upsertMany(preferences, [
    { value: 'new' },
    { id: first.id, value: 'dark' },
    { id: 0, value: 'zero' },
  ])
  assert.deepEqual(saved.map(row => row.id), [2, 1, 0])
  assert.equal((await db.find(preferences, first.id))?.value, 'dark')
  assert.deepEqual(preferences.insertSchema.jsonSchema().required, ['value'])
  assert.equal(preferences.insertSchema.validate({ id: null, value: 'blue' }).issues?.[0]?.code, 'null')
  assert.equal((await db.insert(preferences, { id: undefined, value: 'next' })).id, 3)
  assert.equal((await db.delivery().get()).writes, 0)
})
