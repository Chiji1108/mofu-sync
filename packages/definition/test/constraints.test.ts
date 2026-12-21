import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boolean, counter, definitions, integer, real, rowId, schema, table, text, validateSchema, violation } from '../src/schema.ts'

const inbox = () => schema({
  messages: table({
    id: text(),
    body: text().min(1).max(50),
    copies: integer().positive().default(1).resolve('max'),
    seen: boolean().default(false).resolve('any'),
    draft: text().nullable().local().max(100),
  }, { key: 'id', sync: 'mailbox' }),
})

test('one serializable declaration for constraints, merge rules and local storage', () => {
  const ir = inbox()
  const copy = JSON.parse(JSON.stringify(ir))
  validateSchema(copy)
  assert.deepEqual(copy, ir)
  const [contract] = definitions(ir)
  const columns = copy.tables[0]!.columns
  const fields = contract!.manifest.tables[0]!.columns
  assert.equal(fields.find(c => c.name === 'body')?.format, 'scalar/v1/text//minLength=1,maxLength=50')
  assert.equal(fields.find(c => c.name === 'seen')?.format, 'scalar/v1/boolean/any/')
  assert(!fields.some(c => c.name === 'draft'))
  columns[1]!.constraints = { maxLength: 50, minLength: 1 }
  columns[4]!.constraints!.maxLength = 51
  assert.equal(definitions(copy)[0]!.digest, contract!.digest)
  columns[1]!.constraints.maxLength = 51
  assert.notEqual(definitions(copy)[0]!.digest, contract!.digest)
  Object.assign(columns[1]!.constraints!, { refine: 'fn' })
  assert.throws(() => validateSchema(copy), /does not support the constraint refine/)
})

test('bounds count Unicode scalars and surface a field, path, keyword and limit', () => {
  const body = inbox().tables[0]!.columns[1]!
  assert.equal(violation('messages', body, '🐈'.repeat(50)), undefined)
  const bad = violation('messages', body, '🐈'.repeat(49) + 'e\u0301')
  assert.equal(bad?.code, 'maxLength')
  assert.equal(bad?.limit, 50)
  assert.equal(bad?.table, 'messages')
  assert.equal(bad?.field, 'body')
  assert.deepEqual(bad?.path, ['body'])
  assert.equal(violation('messages', body, '\ud800')?.code, 'unicode')
  assert.equal(violation('messages', body, '\0')?.code, 'unicode')
  assert.equal(violation('messages', body, 12)?.code, 'type')
})

test('incorrect rules fail before generating a contract', () => {
  const check = (value: Parameters<typeof table>[0][string]) =>
    schema({ items: table({ id: text(), value }, { key: 'id', sync: 'room' }) })
  const base = text().min(1)
  check(base.max(1).default('猫'))
  check(base.default('longer'))
  assert.throws(() => check(base.default('')), /default violates minLength/)
  assert.throws(() => check(integer().gt(2).lt(3)), /empty allowed range/)
  assert.throws(() => check(real().max(0).positive()), /empty allowed range/)
  assert.throws(() => check(integer().min(0.5)), /invalid minimum/)
  assert.throws(() => check(boolean().nullable().resolve('any')), /resolver for this type/)
  assert.throws(() => check(integer().local().resolve('min')), /cannot resolve/)
  assert.throws(() => schema({ items: table({ id: text().resolve('first') }, { key: 'id', sync: 'room' }) }), /cannot resolve/)
  // @ts-expect-error A per-device counter delta cannot enforce a global limit.
  assert.throws(() => check(counter().min(0)), /plain text, integer or real/)
  // @ts-expect-error A boolean strategy does not apply to a string.
  assert.throws(() => check(text().resolve('all')), /resolver for this type/)
  // @ts-expect-error The default must be boolean.
  assert.throws(() => check(boolean().default(5)), /unsupported default/)
})

test('rowId belongs only to the sole integer primary key of a local table', () => {
  const columns = { id: rowId(), title: text() }
  const ir = schema({ tasks: table(columns, { key: 'id' }) })
  assert.equal(ir.tables[0]?.columns[0]?.generated, 'rowid')
  assert.deepEqual(definitions(ir), [])
  assert.throws(() => schema({ tasks: table(columns, { key: 'title' }) }), /sole/)
  assert.throws(() => schema({ tasks: table(columns, { key: ['id', 'title'] }) }), /sole/)
  assert.throws(() => schema({ tasks: table(columns, { key: 'id', sync: 'list' }) }), /globally unique/)
  for (const bad of [{ nullable: true }, { default: 5 }, { kind: 'text' }, { generated: 'other' }])
    assert.throws(() => {
      const invalid = structuredClone(ir)
      Object.assign(invalid.tables[0]!.columns[0]!, bad)
      validateSchema(invalid)
    }, /rowId/)
})
