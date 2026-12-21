import assert from 'node:assert/strict'
import { comments, notes, open, queries, relations } from './generated/mofu.ts'

await using db = await open(':memory:')
const home = db.notebook('home')
const away = db.notebook('away')
await home.insert(notes, { id: 'tea', title: 'Tea' })
await away.insert(comments, { id: 'outside', note: 'tea', body: 'Private' })

const request = queries.noteStats(home, { minimum: 0, limit: 5 })
assert.deepEqual(await request.all(), [])
const live = request.watch()
const stop = live.subscribe(() => {
  if (live.current.state === 'ready') console.table(live.current.value)
})
await home.transaction(async tx => {
  await tx.insert(comments, { id: 'one', note: 'tea', body: 'Hello' })
  const row = await queries.noteStats(tx, { minimum: 0, limit: 5 }).first()
  assert.equal(row?.replies, 1)
})
const stats = await request.all()
assert.equal(stats[0]?.replies, 1)
stop()

const thread = await home.from(notes).includeMany(relations.comments.note).first()
assert.deepEqual(thread?.children.map(c => c.id), ['one'])
const outside = await away.from(comments).include(relations.comments.note).first()
assert.deepEqual(outside?.related, { state: 'unavailable', id: 'tea' })

const selected = queries.pickedNotes(home, { ids: ['tea', 'cake'], minimum: 0, maximum: 5 })
assert.deepEqual((await selected.all()).map(note => note.title), ['Tea'])
assert.deepEqual(await queries.pickedNotes(home, { ids: [], minimum: 0, maximum: 5 }).all(), [])

const buckets = await queries.viewBuckets(home, { through: 2 }).all()
assert.deepEqual(buckets.map(b => b.total), [1, 0, 0])
await queries.savePreference(db, { id: 1, value: 'light' })
const saved = await queries.savePreference(db, { id: 1, value: 'dark' })
assert.equal(saved[0]?.value, 'dark')
assert.equal((await queries.settings(db).all())[0]?.value, 'dark')
await queries.removePreference(db, { id: 1 })
assert.deepEqual(await queries.settings(db).all(), [])

await away.insert(notes, { id: 'cake', title: 'Cake' })
const ids = ['tea', 'cake']
const marked = await queries.markNotes(home, { starred: true, ids })
assert.deepEqual(marked, [{ id: 'tea', starred: true }])
await queries.deleteNotes(home, { ids })
assert.equal(await home.find(notes, 'tea'), undefined)
assert.equal((await away.find(notes, 'cake'))?.starred, false)
