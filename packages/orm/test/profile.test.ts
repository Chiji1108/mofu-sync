import { test } from 'node:test'
import assert from 'node:assert/strict'
import { notes, comments, open, queries } from '../../../examples/notes/generated/mofu.ts'
import { days, open as calendar, patterns, relations } from '../../../examples/calendar/generated/mofu.ts'

test('profile a complete actor request without exposing bindings in the SQL trace', async () => {
  await using db = await open(':memory:')
  const home = db.notebook('sensitive-id')
  await home.insert(notes, { id: 'one', title: 'Private memo' })
  await home.insert(comments, { id: 'one', note: 'one', body: 'Reply' })
  await db.notebook('other').insert(notes, { id: 'two', title: 'Private memo' })
  const request = home.request(async reader => {
    const result = await reader.from(notes).where({ title: 'Private memo' }).all()
    const n = await reader.from(notes).where(notes.search('Private')).count()
    const replies = await queries.noteStats.read(reader, { minimum: 0, limit: 5 })
    const raw = await reader.sql`SELECT length(${'private value'}) AS n`
    return { result, n, replies, raw }
  })
  const { value, statements } = await request.profile()
  assert.deepEqual(value, await request.get())
  assert.equal(value.n, 1)
  assert.deepEqual(statements.map(s => s.parameterCount), [2, 2, 4, 1])
  assert.deepEqual(statements.map(s => s.rowCount), [1, 1, 1, 1])
  assert.ok(statements.every(s => s.milliseconds >= 0 && s.plan.length))
  assert.doesNotMatch(JSON.stringify(statements), /sensitive-id|private/i)
  assert.match(JSON.stringify(statements[0]!.plan), /notes_by_title/)
  assert.match(JSON.stringify(statements[1]!.plan), /VIRTUAL TABLE/i)
  assert.deepEqual(await home.from(notes).where({ title: 'Private memo' }).explain(), statements[0]!.plan)
  assert.deepEqual(await queries.noteStats(home, { minimum: 0, limit: 5 }).explain(), statements[2]!.plan)
  assert.ok((await home.from(notes).select({ id: notes.c.id }).explain()).length)
  await assert.rejects(db.profile(tx => tx.sql('DELETE FROM notes')), /read requests/i)
  const after = await db.profile(tx => tx.sql('/* debug */ EXPLAIN QUERY PLAN SELECT 1'))
  assert.equal(after.statements.length, 1)
  assert.deepEqual(after.statements[0]?.plan, [])
  assert.equal((await db.from(notes).count()), 2)
})

test('explain a whole relation path as one query without expanding rows', async () => {
  await using db = await calendar(':memory:')
  const mine = db.account('home')
  assert.ok((await mine.from(days).include(relations.days.pattern).explain()).length)
  const crew = relations.assignments.day.including(relations.assignments.coworker)
  const shifts = relations.days.pattern.includingMany(crew)
  const tree = await mine.from(patterns).limit(7).includeMany(shifts).explain()
  assert.match(JSON.stringify(tree), /days_by_pattern/)
  const profile = await mine.profile(tx => tx.from(patterns).limit(7).includeMany(shifts).all())
  assert.deepEqual(profile.statements[0]?.plan, tree)
  assert.equal(profile.statements.length, 1)
  assert.equal(profile.statements[0]?.rowCount, 0)
})
