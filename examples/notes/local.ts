import assert from 'node:assert/strict'
import { add } from '@mofu-sync/orm'
import { notes, open } from './generated/mofu.ts'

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
