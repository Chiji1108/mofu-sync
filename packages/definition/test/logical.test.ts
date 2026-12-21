import assert from 'node:assert/strict'
import { test } from 'node:test'
import { portableData } from '../src/extensions.ts'
import {
  definitions,
  enumeration,
  id,
  instant,
  local,
  ref,
  schema,
  table,
  text,
  timeOnly,
  validLogical,
  validateSchema,
} from '../src/schema.ts'

test('portable JSON rejects lossy Unicode and array fields before SDK generation', () => {
  assert.throws(() => schema({ settings: table({ key: text({ default: '\ud800' }) }, { key: 'key' }) }), /Unicode/)
  assert.throws(() => portableData({ ['\udfff']: 'invalid' }), /Unicode/)
  assert.throws(() => portableData(['a', , 'b']), /array/)
  assert.throws(() => portableData(Object.assign(['a'], { extra: 'b' })), /array/)
  assert.doesNotThrow(() => portableData({ title: ['☕️', '🗾', '日本語'] }))
})

test('logical types survive JSON and references resolve forward to their target domain', () => {
  const ir = schema({
    days: table(
      { id: id('DayID'), pattern: ref('patterns'), clock: local(timeOnly({ nullable: true })) },
      { key: 'id', sync: 'account' },
    ),
    patterns: table(
      { id: id('PatternID'), account: text(), at: instant(), kind: enumeration('Kind', ['a', 'b']) },
      { key: ['account', 'id'], sync: 'account' },
    ),
  })
  assert.deepEqual(ir.tables[0]?.columns[1]?.logical, { type: 'ref', table: 'patterns', name: 'PatternID' })
  const serialized = JSON.parse(JSON.stringify(ir))
  assert.deepEqual(definitions(serialized), definitions(ir))
  const manifest = definitions(ir)[0]!.manifest
  assert.deepEqual(
    manifest.tables[0]?.columns.map((c) => c.format),
    ['scalar/id/DayID', 'scalar/ref/PatternID/patterns'],
  )
  const malformed = structuredClone(serialized)
  delete malformed.tables[0].columns[0].logical.name
  assert.throws(() => validateSchema(malformed), /portable type/)
  malformed.tables[0].columns[0].logical = { type: 'date', name: 'DateID' }
  assert.throws(() => validateSchema(malformed), /portable type/)
  serialized.tables[0].columns[1].logical.name = 'Other'
  assert.throws(() => validateSchema(serialized), /must match/)
  assert.throws(
    () =>
      schema({
        a: table({ id: id('AID'), friend: ref('b') }, { key: 'id', sync: 'group' }),
        b: table({ id: id('BID') }, { key: 'id', sync: 'account' }),
      }),
    /actor kind/,
  )
  assert.throws(() => schema({ a: table({ id: text(), parent: ref('a') }, { key: 'id' }) }), /requires a single/)
  assert.throws(() => schema({ a: table({ id: id('Item'), kind: enumeration('Item', ['a']) }, { key: 'id' }) }), /conflicting/)
  assert.throws(() => schema({ a: table({ kind: enumeration('Item', ['a', 'A']) }, { key: 'kind' }) }), /duplicate/)
  assert.throws(() => schema({ a: table({ id: id('in valid') }, { key: 'id' }) }), /portable type/)
})
test('Gregorian days, wall times, instants and ids have explicit portable boundaries', () => {
  const accepted = (type: 'date' | 'time' | 'instant', v: unknown) => validLogical({ type }, v)
  for (const x of ['0001-01-01', '1582-10-14', '2000-02-29', '9999-12-31']) assert(accepted('date', x))
  for (const x of ['0000-12-01', '1900-02-29', '2024-04-31', '2024-1-01', '2024-02-01Z']) assert(!accepted('date', x))
  for (const x of ['00:00:00', '23:59:59']) assert(accepted('time', x))
  for (const x of ['24:00:00', '00:00:60', '09:30', '2:30:12', '12:30:00.00']) assert(!accepted('time', x))
  for (const x of [-62135596800000, 0, 253402300799999]) assert(accepted('instant', x))
  for (const x of [-62135596800001, 253402300800000, 0.2, Infinity, NaN]) assert(!accepted('instant', x))
  for (const x of ['', '\0', 'a\0b', '\ud800']) assert(!validLogical({ type: 'id', name: 'ID' }, x))
})
