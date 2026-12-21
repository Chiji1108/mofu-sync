import type { ColumnIR, TableIR } from './schema.ts'

/** The portable numeric and string keywords of JSON Schema. Storage,
 * presence, logical types and conflict semantics stay in Mofu's IR. */
export type Constraints = {
  minLength?: number
  maxLength?: number
  minimum?: number
  exclusiveMinimum?: number
  maximum?: number
  exclusiveMaximum?: number
}
export type Resolution = 'first' | 'rejectConflict' | 'latestEdit' | 'min' | 'max' | 'any' | 'all'
export type ValidationCode = keyof Constraints | 'type' | 'required' | 'null' | 'unknown' | 'immutable' | 'unicode' | 'empty'
export type ValidationIssue = {
  table: string
  field: string
  code: ValidationCode
  message: string
  path: readonly string[]
  limit?: number
}

export function issue(table: string, field: string, code: ValidationCode, detail: string, limit?: number): ValidationIssue {
  const path = field ? [field] : []
  return { table, field, code, message: [table, ...path].join('.') + ' ' + detail, path, ...(limit !== undefined && { limit }) }
}

export class ValidationError extends TypeError {
  readonly issues: readonly ValidationIssue[]
  constructor(issues: readonly ValidationIssue[]) {
    super(issues.map(problem => problem.message).join('\n'))
    this.name = 'ValidationError'
    this.issues = issues
  }
}

const descriptions = {
  minLength: 'must contain at least',
  maxLength: 'must contain at most',
  minimum: 'must be at least',
  exclusiveMinimum: 'must be greater than',
  maximum: 'must be at most',
  exclusiveMaximum: 'must be less than',
}
export const keywords = Object.keys(descriptions) as (keyof Constraints)[]

/** Check a present, non-null scalar after converting to its SQLite representation. */
export function violation(table: string, column: ColumnIR, value: unknown): ValidationIssue | undefined {
  const rules = column.constraints
  if (!rules || value == null) return
  const name = column.name
  const text = typeof value === 'string'
  if (text !== (column.kind === 'text'))
    return issue(table, name, 'type', 'must be ' + column.kind)
  if (column.kind === 'integer' && !Number.isSafeInteger(value))
    return issue(table, name, 'type', 'must be a safe integer')
  if (text && (!value.isWellFormed() || value.includes('\0')))
    return issue(table, name, 'unicode', 'must contain valid Unicode without a NUL character')
  if (!text && (typeof value !== 'number' || !Number.isFinite(value)))
    return issue(table, name, 'type', 'must be a finite number')
  let n = text ? 0 : Number(value)
  if (text) for (const _ of value) n++
  for (const code of keywords) {
    const limit = rules[code]
    if (limit === undefined) continue
    if (
      ((code === 'minimum' || code === 'minLength') && n < limit) ||
      ((code === 'maximum' || code === 'maxLength') && n > limit) ||
      (code === 'exclusiveMinimum' && n <= limit) ||
      (code === 'exclusiveMaximum' && n >= limit)
    ) {
      return issue(table, name, code, descriptions[code] + ' ' + limit + (text ? ' Unicode characters' : ''), limit)
    }
  }
}

export function validatePolicy(table: TableIR, column: ColumnIR) {
  const { kind, name, constraints: rules, resolve } = column
  const fail = (message: string): never => { throw new Error(table.name + '.' + name + ' ' + message) }
  const scalar = !column.logical && !column.extension && !column.payload
  if (resolve !== undefined) {
    const sync = table.sync
    if (!scalar || !sync || column.local || table.key.includes(name) || name === sync.actor ||
        sync.partitionBy === name || sync.parent?.by.includes(name) ||
        !['text', 'integer', 'real', 'boolean'].includes(kind))
      fail('cannot resolve a local, identifying or non-scalar column')
    const supported = ['first', 'latestEdit', 'rejectConflict']
    if (!column.nullable && kind === 'boolean') supported.push('any', 'all')
    if (!column.nullable && (kind === 'integer' || kind === 'real')) supported.push('min', 'max')
    if (!supported.includes(resolve)) fail('cannot use the ' + resolve + ' resolver for this type')
  }
  if (rules === undefined) return
  if (table.sync?.actor === name) fail('cannot constrain the actor column')
  if (!rules || typeof rules !== 'object' || Array.isArray(rules) || !Object.keys(rules).length ||
      !scalar || !['text', 'integer', 'real'].includes(kind))
    fail('needs a plain text, integer or real column for constraints')
  for (const [keyword, n] of Object.entries(rules)) {
    const length = keyword === 'minLength' || keyword === 'maxLength'
    if (!Object.hasOwn(descriptions, keyword) || length !== (kind === 'text'))
      fail('does not support the constraint ' + keyword)
    if (!Number.isFinite(n) || (length && n < 0) || (kind !== 'real' && !Number.isSafeInteger(n)))
      fail('has an invalid ' + keyword)
  }
  const distance = kind === 'integer' ? 1 : 0
  const low = Math.max(rules.minLength ?? rules.minimum ?? -Infinity, (rules.exclusiveMinimum ?? -Infinity) + distance)
  const high = Math.min(rules.maxLength ?? rules.maximum ?? Infinity, (rules.exclusiveMaximum ?? Infinity) - distance)
  if (low > high || (kind === 'integer' && (low > Number.MAX_SAFE_INTEGER || high < Number.MIN_SAFE_INTEGER)) ||
      (kind === 'real' && (low === rules.exclusiveMaximum || high === rules.exclusiveMinimum ||
        rules.exclusiveMinimum === Number.MAX_VALUE || rules.exclusiveMaximum === -Number.MAX_VALUE)))
    fail('has an empty allowed range')
  if (column.default !== undefined) {
    const bad = violation(table.name, column, column.default)
    if (bad) fail('default violates ' + bad.code)
  }
}

/** A canonical scalar format keeps rule changes in the negotiated contract.
 * Reordering a chain does not change the contract. */
export function scalarPolicy(column: ColumnIR) {
  if (!column.constraints && !column.resolve) return undefined
  const rules = keywords.flatMap(k => column.constraints?.[k] === undefined ? [] : [k + '=' + column.constraints[k]])
  return 'scalar/v1/' + column.kind + '/' + (column.resolve ?? '') + '/' + rules.join(',')
}
