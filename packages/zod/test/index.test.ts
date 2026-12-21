import { test } from 'node:test'
import assert from 'node:assert/strict'
import { z } from 'zod'
import { notes } from '../../../examples/notes/generated/mofu.ts'
import { toZod } from '../src/index.ts'

test('Zod forms retain typed fields, issue paths, omission and the original byte value', () => {
  const form = toZod(notes.insertSchema.pick('title', 'rating', 'preview'))
  const data: z.input<typeof form> = { title: 'Tea', preview: new Uint8Array([0x15]) }
  const output: z.output<typeof form> = form.parse(data)
  assert.deepEqual(output, data)
  const result = form.safeParse({ title: null, rating: 6 })
  assert(!result.success)
  assert.deepEqual(result.error.issues.map(i => [i.path, i.code === 'custom' && i.params?.code]), [
    [['title'], 'null'], [['rating'], 'maximum'],
  ])
  assert(!form.refine(value => value.title.trim().length > 0).safeParse({ title: ' ' }).success)
  if (false) {
    // @ts-expect-error required on insert
    const missing: z.input<typeof form> = {}
    // @ts-expect-error no id on this form
    output.id
  }
})
