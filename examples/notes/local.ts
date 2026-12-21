import assert from 'node:assert/strict'
import { add, avg, sum } from '@mofu-sync/orm'
import { notes, open, preferences } from './generated/mofu.ts'

await using db = await open(':memory:')
const home = db.notebook('home')
await home.insertMany(notes, [
  { id: 'a', title: 'Coffee', draft: 'Buy filters' },
  { id: 'b', title: 'Tea' },
])
const saved = await home.upsert(notes, { id: 'a', title: 'Espresso' })
assert.equal(saved.draft, 'Buy filters')
const changed = await home.byKey(notes, 'a').update({ views: add(1) }, { returning: true })
assert.equal(changed[0]?.views, 1)
const note = await home.find(notes, 'a')
assert.equal(note?.title, 'Espresso')
console.log(note?.title, note?.views)

const form = notes.insertSchema.pick('title', 'rating')
const result = form.validate({ title: 'Tea', rating: 6 })
assert.equal(result.issues?.[0]?.code, 'maximum')
assert.deepEqual(result.issues?.[0]?.path, ['rating'])

const patch = notes.updateSchema.pick('rating').parse({ rating: null })
await home.byKey(notes, 'a').update(patch)
assert.deepEqual(form['~standard'].jsonSchema.input({ target: 'draft-2020-12' }), form.jsonSchema())

const { starred, views, rating } = notes.c
const grouped = home.from(notes)
  .select({ starred, views: sum(views), rating: avg(rating) })
  .groupBy(starred)
  .orderBy('views', 'desc')
assert.deepEqual(await grouped.all(), [{ starred: false, views: 1, rating: null }])
const titles = await home.from(notes).orderBy(notes.c.title.asc()).select({ title: notes.c.title }).all()
assert.deepEqual(titles, [{ title: 'Espresso' }, { title: 'Tea' }])

const created = await db.insert(preferences, { value: 'light' })
const updated = await db.upsert(preferences, { id: created.id, value: 'dark' })
assert.equal(updated.id, created.id)
assert.equal(updated.value, 'dark')

const snapshot = await db.export()
await using preview = await open({ snapshot })
await preview.notebook('home').byKey(notes, 'b').update({ title: 'Coffee' })
assert.equal((await home.find(notes, 'b'))?.title, 'Tea')
assert.equal((await preview.notebook('home').find(notes, 'b'))?.title, 'Coffee')
