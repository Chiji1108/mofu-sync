import assert from 'node:assert/strict'
import { comments, notes, open, queries } from './generated/mofu.ts'

await using db = await open(':memory:')
const home = db.notebook('home')
await home.insert(notes, { id: 'tea', title: 'Oolong' })
await home.insert(comments, { id: 'one', note: 'tea', body: 'Hello' })

const request = home.request(async reader => ({
  matches: await reader.from(notes).where({ title: 'Oolong' }).all(),
  stats: await queries.noteStats.read(reader, { minimum: 0, limit: 5 }),
}))
const { value, statements } = await request.profile()
for (const { sql, rowCount, milliseconds, plan } of statements) {
  console.log(sql, { rowCount, milliseconds })
  console.table(plan)
}
assert.equal(value.matches[0]?.title, 'Oolong')
assert.equal(value.stats[0]?.replies, 1)
assert.equal(statements.length, 2)
assert.doesNotMatch(JSON.stringify(statements), /home|Oolong/)
const plan = await home.from(notes).where({ title: 'Oolong' }).explain()
assert.deepEqual(plan, statements[0]?.plan)
