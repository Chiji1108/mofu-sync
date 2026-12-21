import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import type { StandardSchemaV1, StandardJSONSchemaV1 } from '@standard-schema/spec'
import { notes, open, preferences } from '../../../examples/notes/generated/mofu.ts'
import { open as calendar, repeats, RepeatID, PatternID } from '../../../examples/calendar/generated/mofu.ts'
import { notes as testServer } from '../../../native/test/host.ts'
import { add, dateOnly, ValidationError } from '../src/index.ts'
import { sqlite } from '../src/node.ts'

test('a form can use a typed subset without defaulting, casting or leaking other fields', async () => {
  const form = notes.insertSchema.pick('title', 'rating', 'starred')
  const spec: StandardSchemaV1<{ title: string; rating?: number | null; starred?: boolean }> = form
  const result = await spec['~standard'].validate({ title: '🍵', rating: null, starred: undefined })
  assert(!result.issues)
  assert.deepEqual(result.value, { title: '🍵', rating: null })
  const bad = form.validate({ title: null, rating: '3', starred: 'false', id: 'forged' })
  assert.deepEqual(bad.issues?.map(i => [i.path, i.code]), [
    [['id'], 'unknown'], [['title'], 'null'], [['starred'], 'type'], [['rating'], 'type'],
  ])
  assert.equal(form.validate({}).issues?.[0]?.code, 'required')
  assert.equal(notes.updateSchema.validate({}).issues?.[0]?.code, 'empty')
  assert.equal(notes.updateSchema.validate({ id: 'forged' }).issues?.[0]?.code, 'unknown')
  assert.deepEqual(notes.updateSchema.parse({ draft: null }), { draft: null })
  assert.equal(notes.updateSchema.validate({ starred: null }).issues?.[0]?.code, 'null')
  assert.equal(notes.updateSchema.validate({ views: add(1) }).issues?.[0]?.code, 'type')
  assert.equal(notes.updateSchema.validate({ tags: ['a', 'a'] }).issues?.[0]?.code, 'type')
  assert.equal(notes.updateSchema.validate({ attributes: { bad: {} } }).issues?.[0]?.code, 'type')
  assert.equal(notes.updateSchema.validate({ tags: [NaN] }).issues?.[0]?.code, 'type')
  const expected: StandardSchemaV1.InferOutput<typeof form> = { title: 'Tea' }
  assert.deepEqual(form.parse(expected), expected)
  if (false) {
    // @ts-expect-error Only editable fields appear on update forms.
    notes.updateSchema.pick('id')
    // @ts-expect-error Ratings are numbers.
    expected.rating = '5'
    // @ts-expect-error The subject is required on insert.
    const empty: StandardSchemaV1.InferInput<typeof form> = {}
  }

  const json: StandardJSONSchemaV1 = form
  const exported = json['~standard'].jsonSchema.input({ target: 'draft-07' })
  assert.deepEqual(exported.required, ['title'])
  assert.equal(exported.additionalProperties, false)
  assert.deepEqual((exported.properties as Record<string, unknown>).rating, {
    anyOf: [{ type: 'number', minimum: 0, maximum: 5 }, { type: 'null' }],
  })
  assert.throws(() => notes.insertSchema.jsonSchema(), /notes.preview.*pick/)
  assert.throws(() => form.jsonSchema({ target: 'openapi-3.0' }), /Unsupported/)
})

test('local writes, upsert and bulk share validation and preserve omitted and null', async () => {
  await using db = await open(':memory:')
  const first = { id: 1, value: '🍵'.repeat(50) }
  assert.deepEqual(await db.insert(preferences, first), first)
  const bad = { id: 2, value: '🍵'.repeat(49) + 'e\u0301' }
  const check = (e: unknown) => {
    assert(e instanceof ValidationError)
    assert.deepEqual(e.issues, preferences.insertSchema.validate(bad).issues)
    assert.equal(e.issues[0]!.code, 'maxLength')
    return true
  }
  await assert.rejects(db.insert(preferences, bad), check)
  await assert.rejects(db.upsertMany(preferences, [{ id: 1, value: 'changed' }, bad]), check)
  await assert.rejects(db.byKey(preferences, 1).update({ value: bad.value }), check)
  assert.deepEqual(await db.find(preferences, 1), first)
  assert.equal((await db.from(preferences).where(preferences.c.value.eq(bad.value)).count()), 0)
  assert.equal(preferences.updateSchema.validate({ value: '' }).issues?.[0]?.code, 'minLength')
  assert.equal(preferences.updateSchema.validate({ value: '\udfff' }).issues?.[0]?.code, 'unicode')
  await assert.rejects(db.sql("UPDATE preferences SET value=''"), /mofu:minLength:preferences.value/)
  await assert.rejects(db.sql("UPDATE preferences SET value=char(0)"), /mofu:unicode:preferences.value/)
  const mine = db.notebook('one')
  const input = { id: 'n', title: 'Tea', rating: 5, draft: 'mine', starred: true }
  await mine.insert(notes, input)
  const row = await mine.upsert(notes, notes.insertSchema.parse({ id: 'n', title: 'Cup' }))
  assert.equal(row.starred, true)
  assert.equal(row.draft, 'mine')
  await assert.rejects(mine.byKey(notes, 'n').update({ rating: 5.1 }), ValidationError)
  await mine.byKey(notes, 'n').update(notes.updateSchema.parse({ rating: null }))
  assert.equal((await mine.find(notes, 'n'))?.rating, null)
})

test('a computed update checks the result, rolls back and reports the same keyword', async () => {
  await using db = await calendar(':memory:')
  const id = RepeatID('every-other-day')
  await db.insert(repeats, { id, pattern: PatternID('early'), first: dateOnly('2026-01-01'), intervalDays: 2 })
  await db.byKey(repeats, id).update({ intervalDays: add(-1) })
  await assert.rejects(db.byKey(repeats, id).update({ intervalDays: add(-1) }), e =>
    e instanceof ValidationError && e.issues[0]?.code === 'exclusiveMinimum' && e.issues[0].field === 'intervalDays')
  assert.equal((await db.find(repeats, id))?.intervalDays, 1)
})

test('the Durable Object rejects a client that bypassed the local rules, then accepts its next valid write', async t => {
  const host = await testServer()
  t.after(host.close)
  using handle = new DatabaseSync(':memory:')
  await using database = sqlite(handle)
  await using db = await open({ database, identity: 'demo', server: host.server, token: async () => 'local-test', pollInterval: false })
  const space = db.notebook('checks')
  const signal = AbortSignal.timeout(8000)
  const row = { id: 'a', title: 'Tea', rating: 2 }
  await space.insert(notes, row)
  await space.sync({ signal })
  // A non-Mofu client is free to send its own wire values.
  for (const { name } of handle.prepare("SELECT name FROM sqlite_schema WHERE type='trigger' AND name GLOB '_mofu_check_*'").all())
    handle.exec('DROP TRIGGER "' + name + '"')
  handle.exec("UPDATE notes SET rating=6 WHERE id='a'")
  await space.sync({ signal })
  const status = space.status(notes, { id: 'a' })
  const failure = (await status.get()).failures[0]?.failure
  assert(failure?.kind === 'rejected')
  assert.match(failure.reason, /maximum.*notes.rating/)
  assert.equal((await space.find(notes, 'a'))?.rating, 2)
  await space.byKey(notes, 'a').update({ rating: 4 })
  await space.sync({ signal })
  assert.equal((await space.find(notes, 'a'))?.rating, 4)
})
