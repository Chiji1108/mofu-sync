import assert from 'node:assert/strict'
import { notes, open } from './generated/mofu.ts'

await using db = await open(':memory:')
const home = db.notebook('home')
await home.insertMany(notes, [
  { id: 'a', title: 'Tokyo', draft: '東京駅前' },
  { id: 'b', title: '新宿駅' },
])
await db.notebook('work').insert(notes, { id: 'c', title: '東京駅' })

const matches = home.from(notes).where(notes.search('東京駅')).orderBy(notes.c.title.asc())
assert.deepEqual((await matches.all()).map(n => n.id), ['a'])

const results = matches.watch()
const stop = results.subscribe(() => {
  if (results.current.state === 'ready') console.log(results.current.value.map(n => n.title))
})

await home.byKey(notes, 'a').update({ draft: null })
assert.equal(await matches.count(), 0)
assert.equal(await home.from(notes).where(notes.search('新宿')).count(), 1)
stop()
