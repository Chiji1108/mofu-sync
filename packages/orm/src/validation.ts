import type { StandardSchemaV1, StandardJSONSchemaV1 } from '@standard-schema/spec'
import {
  ValidationError, issue, violation, keywords, type ColumnIR, type TableIR, type ValidationIssue,
} from '@mofu-sync/definition/schema'
import type { SQLValue } from './table.ts'

export class Increment {
  readonly amount: number
  constructor(amount: number) {
    this.amount = amount
  }
}

type Encode = (field: ColumnIR, value: unknown) => SQLValue
type Prepared = { name: string; value: SQLValue; plus: boolean }
type Result<I> = { value: I; issues?: undefined } | { issues: readonly ValidationIssue[] }
const required = (c: ColumnIR) => !c.nullable && c.default === undefined
const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null)

/** Form validation and write encoding share the same path. Expressions
 * such as add(1) only exist in writes. They are checked by SQLite after
 * evaluating the assignment against each affected row. */
export function prepare(
  table: string, columns: ColumnIR[], update: boolean, encode: Encode, input: unknown, expressions = false,
  collect?: (name: string, value: unknown) => void,
): { fields: Prepared[]; issues: ValidationIssue[] } {
  const issues: ValidationIssue[] = []
  const fields: Prepared[] = []
  if (!record(input)) return { fields, issues: [issue(table, '', 'type', 'expects an object')] }
  for (const name of Object.keys(input))
    if (!columns.some(c => c.name === name)) issues.push(issue(table, name, 'unknown', 'is not a writable field'))
  for (const field of columns) {
    const name = field.name
    const value = Object.prototype.propertyIsEnumerable.call(input, name) ? input[name] : undefined
    if (value === undefined) {
      if (!update && required(field)) issues.push(issue(table, name, 'required', 'is required'))
      continue
    }
    if (value === null && !field.nullable) {
      issues.push(issue(table, name, 'null', 'cannot be null'))
      continue
    }
    const plus = expressions && update && value instanceof Increment
    if (plus && (field.logical || !['integer', 'counter', 'real'].includes(field.kind))) {
      issues.push(issue(table, name, 'type', 'cannot be incremented'))
      continue
    }
    try {
      const stored = encode(field, plus ? value.amount : value)
      const bad = !plus && violation(table, field, stored)
      if (bad) issues.push(bad)
      else {
        fields.push({ name, value: stored, plus })
        collect?.(name, value)
      }
    } catch (error) {
      issues.push(issue(table, name, 'type', error instanceof Error ? error.message : 'has an invalid value'))
    }
  }
  if (update && !fields.length && !issues.length) issues.push(issue(table, '', 'empty', 'expects at least one field to change'))
  return { fields, issues }
}

/** No implicit casts and no eager defaults. An omitted field on upsert
 * still means "leave the previous value alone" after form validation. */
export class InputSchema<I extends object> implements StandardSchemaV1<I>, StandardJSONSchemaV1<I> {
  private readonly table: string
  private readonly columns: ColumnIR[]
  private readonly update: boolean
  private readonly encode: Encode
  readonly '~standard': StandardSchemaV1.Props<I> & StandardJSONSchemaV1.Props<I> & { validate: (value: unknown) => Result<I> }

  constructor(spec: Pick<TableIR, 'name' | 'columns'>, update: boolean, encode: Encode) {
    this.table = spec.name
    this.columns = spec.columns
    this.update = update
    this.encode = encode
    const json = (options: StandardJSONSchemaV1.Options) => this.jsonSchema(options)
    this['~standard'] = {
      version: 1,
      vendor: 'mofu',
      validate: (value: unknown) => this.validate(value),
      jsonSchema: { input: json, output: json },
    }
  }

  pick<K extends keyof I & string>(...keys: readonly K[]): InputSchema<Pick<I, K>> {
    for (const name of keys)
      if (!this.columns.some(c => c.name === name)) throw new Error('Unknown form field ' + this.table + '.' + name)
    return new InputSchema({ name: this.table, columns: this.columns.filter(c => keys.some(k => k === c.name)) }, this.update, this.encode)
  }

  validate(value: unknown): Result<I> {
    const values: [string, unknown][] = []
    const { issues } = prepare(this.table, this.columns, this.update, this.encode, value, false, (name, v) => values.push([name, v]))
    if (issues.length) return { issues }
    return { value: Object.fromEntries(values) as I }
  }

  parse(value: unknown): I {
    const result = this.validate(value)
    if (result.issues) throw new ValidationError(result.issues)
    return result.value
  }

  jsonSchema({ target }: StandardJSONSchemaV1.Options = { target: 'draft-2020-12' }): Record<string, unknown> {
    if (target !== 'draft-2020-12' && target !== 'draft-07') throw new Error('Unsupported JSON Schema target ' + target)
    return {
      type: 'object',
      properties: Object.fromEntries(this.columns.map(c => [c.name, jsonProperty(this.table, c)])),
      ...(this.update ? { minProperties: 1 } : { required: this.columns.filter(required).map(c => c.name) }),
      additionalProperties: false,
    }
  }
}

function jsonProperty(table: string, c: ColumnIR): object {
  const unsupported = () => {
    throw new Error('Cannot export ' + table + '.' + c.name + ' as JSON Schema. Select JSON fields with pick().')
  }
  if (c.extension || c.kind === 'bytes' || c.kind === 'attachment') return unsupported()
  const l = c.logical
  const constraint = (() => {
    if (l?.type === 'enum') return { type: 'string', enum: [...l.values] }
    if (l?.type === 'time') return { type: 'string', pattern: '^(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]$' }
    if (l?.type === 'date') return { type: 'string', format: 'date', pattern: '^(?!0000)[0-9]{4}-[0-9]{2}-[0-9]{2}$' }
    if (l?.type === 'instant') return { type: 'integer', minimum: -62135596800000, maximum: 253402300799999 }
    if (l?.type === 'id' || l?.type === 'ref') return { type: 'string', minLength: 1, pattern: '^[^\\u0000]*$' }
    switch (c.kind) {
      case 'boolean': return { type: 'boolean' }
      case 'text': return { type: 'string', ...(c.constraints && { pattern: '^[^\\u0000]*$', ...c.constraints }) }
      case 'integer':
      case 'counter':
        return { type: 'integer', minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER, ...c.constraints }
      case 'real': return { type: 'number', ...c.constraints }
      case 'set': return { type: 'array', uniqueItems: true, items: { type: ['string', 'number'] } }
      case 'map': return { type: 'object', additionalProperties: { type: ['string', 'number', 'boolean', 'null'] } }
      default: return unsupported()
    }
  })()
  return c.nullable ? { anyOf: [constraint, { type: 'null' }] } : constraint
}

/** CHECK and trigger failures for a computed update, such as add(-1).
 * Leave other SQLite errors (including app-defined triggers) intact. */
export function writeError(error: unknown, spec: TableIR): unknown {
  if (!(error instanceof Error)) return error
  for (const field of [...spec.columns].sort((a, b) => b.name.length - a.name.length)) {
    if (!field.constraints) continue
    for (const code of ['type', 'unicode', ...keywords] as const) {
      if (!error.message.includes('mofu:' + code + ':' + spec.name + '.' + field.name)) continue
      const limit = code === 'type' || code === 'unicode' ? undefined : field.constraints[code]
      return new ValidationError([issue(spec.name, field.name, code, 'violates ' + code, limit)])
    }
  }
  return error
}
