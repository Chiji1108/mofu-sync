import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Type, type Static } from 'typebox'
import { Compile } from 'typebox/compile'
import { notes, preferences } from '../../../examples/notes/generated/mofu.ts'
import { toTypeBox } from '../src/index.ts'

test('TypeBox keeps static types and validates the generated subset when compiled', () => {
  const fields = toTypeBox(notes.insertSchema.pick('title', 'rating'))
  const form = Type.Object({ note: fields })
  const data: Static<typeof form> = { note: { title: 'Tea', rating: null } }
  const check = Compile(form)
  assert(check.Check(data))
  assert(check.Check({ note: { title: 'Tea' } }))
  assert(!check.Check({ note: { title: 'Tea', rating: 6 } }))
  assert(!check.Check({ note: { rating: 3 } }))
  assert(!check.Check({ note: { title: 'Tea', id: 'forged' } }))
  const text = Compile(toTypeBox(preferences.updateSchema))
  assert(text.Check({ value: '🍵'.repeat(50) }))
  assert(!text.Check({ value: '🍵'.repeat(49) + 'e\u0301' }))
  assert(!text.Check({ value: '\ud800' }))
  assert.throws(() => toTypeBox(notes.insertSchema), /notes.preview.*pick/)
  if (false) {
    // @ts-expect-error rating must be a number or null
    data.note.rating = '3'
    // @ts-expect-error required on insert
    const missing: Static<typeof form> = { note: {} }
  }
})
