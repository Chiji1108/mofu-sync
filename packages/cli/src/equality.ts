import type { ColumnIR } from '@mofu-sync/definition/schema'
import { member } from './names.ts'

type Field = { name: string; type: ColumnIR; list?: true }
const rawText = ({ type }: Field) => type.kind === 'text' && !type.logical && !type.extension

/** Match SQLite BINARY in Swift rows and request keys. Swift String.== folds
 * distinct Unicode spellings, including spellings in an optional or array. */
export function swiftEquality(fields: Field[], indent: string) {
  if (!fields.some(rawText)) return []
  function access(field: Field, side: string) {
    const property = side + '.' + member(field.name)
    if (!rawText(field)) return property
    return field.type.nullable || field.list
      ? property + '.map(SQLValue.text)' : 'SQLValue.text(' + property + ')'
  }
  return [
    'public static func == (lhs: Self, rhs: Self) -> Bool {',
    ...fields.map(field => '  guard ' + access(field, 'lhs') + ' == ' + access(field, 'rhs') + ' else { return false }'),
    '  return true',
    '}',
  ].map(line => indent + line)
}

/** Kotlin data classes compare byte arrays by identity. Keep equality and
 * hashing consistent when an unchanged BLOB comes from another SQL read. */
export function kotlinRowEnd(row: string, fields: Field[], indent = '') {
  const bytes = (f: Field) => f.type.kind === 'bytes' && !f.type.extension
  if (!fields.some(bytes)) return [indent + ')']
  function comparison(field: Field) {
    const name = member(field.name)
    const a = 'this.' + name
    const b = 'other.' + name
    if (bytes(field)) return a + '.contentEquals(' + b + ')'
    if (field.type.kind === 'real' && !field.type.extension)
      return field.type.nullable ? '(' + a + '?.equals(' + b + ') ?: (' + b + ' == null))' : a + '.equals(' + b + ')'
    return a + ' == ' + b
  }
  return [
    ') {',
    '    override fun equals(other: Any?): Boolean = this === other || (other is ' + row,
    ...fields.map(field => '        && ' + comparison(field)),
    '    )',
    '    override fun hashCode(): Int {',
    '        var result = 1',
    ...fields.map(field => '        result = 31 * result + this.' + member(field.name) +
      (bytes(field) ? '.contentHashCode()' : '.hashCode()')),
    '        return result',
    '    }',
    '}',
  ].map(line => indent + line)
}
