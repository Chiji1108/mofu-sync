import assert from 'node:assert/strict'
import { open, notes } from './generated/mofu.ts'

await using db = await open(':memory:')
const home = db.notebook('home')
const query = home.from(notes)
await using updates = query.watch().values()
assert.deepEqual((await updates.next()).value, [])

await home.insert(notes, { id: 'a', title: 'Coffee' })
const rows = (await updates.next()).value
assert.equal(rows?.[0]?.title, 'Coffee')

// The same query can be consumed directly in a loop.
for await (const rows of query.watch()) {
  console.log(rows.map(note => note.title))
  break
}
