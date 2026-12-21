import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual as equal } from 'node:util'
import { keywords, type ColumnIR, type SchemaIR, type ValidationCode } from '@mofu-sync/definition/schema'

const quote = (s: string) => '"' + s.replaceAll('"', '""') + '"'
const literal = (s: string) => "'" + s.replaceAll("'", "''") + "'"

function checks(table: string, c: ColumnIR, prefix = '') {
  const v = prefix + quote(c.name)
  const tests: { code: ValidationCode; name: string; test: string }[] = []
  if (!c.constraints) return tests
  const check = (code: ValidationCode, sql: string) => {
    tests.push({ code, name: 'mofu:' + code + ':' + table + '.' + c.name, test: v + ' IS NULL OR (' + sql + ')' })
  }
  if (c.kind === 'text') {
    check('type', "typeof(" + v + ")='text'")
    check('unicode', 'instr(' + v + ',char(0))=0')
  } else if (c.kind === 'integer') {
    check('type', "typeof(" + v + ")='integer' AND " + v + ' BETWEEN -9007199254740991 AND 9007199254740991')
  } else {
    check('type', "typeof(" + v + ") IN ('integer','real') AND " + v + ' BETWEEN -1.7976931348623157e308 AND 1.7976931348623157e308')
  }
  const operators = { minLength: '>=', maxLength: '<=', minimum: '>=', maximum: '<=', exclusiveMinimum: '>', exclusiveMaximum: '<' }
  for (const code of keywords) {
    const limit = c.constraints[code]
    if (limit !== undefined) check(code, (c.kind === 'text' ? 'length(' + v + ')' : v) + operators[code] + limit)
  }
  return tests
}

export function columnChecks(table: string, c: ColumnIR) {
  return checks(table, c).map(({ name, test }) => 'CONSTRAINT ' + quote(name) + ' CHECK (' + test + ')')
}

// SQLite cannot add a CHECK to an existing column without rebuilding the
// table. Two BEFORE triggers keep existing rowids, foreign keys, indexes,
// app-specific triggers, defaults and columns outside the ORM intact.
function triggers(table: string, c: ColumnIR) {
  const id = createHash('sha256').update(JSON.stringify([table, c.name])).digest('hex').slice(0, 20)
  const cases = checks(table, c, 'NEW.').map(({ name, test }) =>
    '    WHEN NOT (' + test + ') THEN RAISE(ABORT,' + literal(name) + ')')
  return ['INSERT', 'UPDATE'].map(op => {
    const name = '_mofu_check_' + op.toLowerCase() + '_' + id
    const sql = 'CREATE TRIGGER ' + quote(name) + ' BEFORE ' + op +
      (op === 'UPDATE' ? ' OF ' + quote(c.name) : '') + ' ON ' + quote(table) + '\n' +
      'BEGIN\n  SELECT CASE\n' + cases.join('\n') + '\n  END;\nEND'
    return { name, sql }
  })
}

/** Validate all existing values inside the same transaction that installs
 * the new guards. Only the first violation is copied, as a keyword index.
 * Named checks make the failing field visible even on older SQLite. */
export function constrain(table: string, before: ColumnIR, after: ColumnIR): string[] {
  if (equal(before.constraints, after.constraints)) return []
  for (const key of keywords) {
    const old = before.constraints?.[key]
    const next = after.constraints?.[key]
    if (old === undefined) continue
    const lower = key === 'minLength' || key === 'minimum' || key === 'exclusiveMinimum'
    if (next === undefined || (lower ? next < old : next > old))
      throw new Error('Relaxing ' + table + '.' + after.name + ' ' + key + ' needs a reviewed table rebuild to remove the old CHECK')
  }
  const tests = checks(table, after)
  const fail = tests.map(({ name }, i) => 'CONSTRAINT ' + quote(name) + ' CHECK (failed<>' + i + ')')
  const cases = tests.map(({ test }, i) => 'WHEN NOT (' + test + ') THEN ' + i)
  const statements = [
    'CREATE TABLE "_mofu_validate" (failed INTEGER, ' + fail.join(', ') + ')',
    'INSERT INTO "_mofu_validate" SELECT failed FROM (SELECT CASE ' + cases.join(' ') +
       ' END AS failed FROM ' + quote(table) + ') WHERE failed IS NOT NULL LIMIT 1',
    'DROP TABLE "_mofu_validate"',
  ]
  for (const trigger of triggers(table, after)) {
    if (before.constraints) statements.push('DROP TRIGGER IF EXISTS ' + quote(trigger.name))
    statements.push(trigger.sql)
  }
  return statements
}

export function verifyChecks(db: DatabaseSync, table: string, c: ColumnIR) {
  if (!c.constraints) return
  const schema = db.prepare('SELECT sql FROM sqlite_schema WHERE tbl_name=? AND name=?')
  const ddl = String(schema.get(table, table)?.sql)
  if (columnChecks(table, c).every(check => ddl.includes(check))) return
  if (triggers(table, c).every(t => schema.get(table, t.name)?.sql === t.sql)) return
  throw new Error('Missing SQLite checks for ' + table + '.' + c.name + '. Generate the constraint migration before custom SQL.')
}

/** Report counts on the private preview copy, without printing user data. */
export function constraintErrors(db: DatabaseSync, schema: SchemaIR) {
  const errors: string[] = []
  for (const t of schema.tables) {
    const columns = new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all(t.name).map(v => v.name))
    for (const c of t.columns) {
      if (!columns.has(c.name)) continue
      const tests = checks(t.name, c)
      if (!tests.length) continue
      const counts = tests.map(({ test, code }) => 'count(*) FILTER (WHERE NOT (' + test + ')) AS ' + quote(code))
      const row = db.prepare('SELECT ' + counts.join(', ') + ' FROM ' + quote(t.name)).get()!
      for (const { code } of tests) {
        const n = Number(row[code])
        if (n) errors.push(quote(t.name) + '.' + quote(c.name) + ' violates ' + code + ' in ' + n + (n === 1 ? ' row' : ' rows'))
      }
    }
  }
  return errors
}

// SQLite rewrites column references but leaves named CHECK diagnostics and
// trigger names unchanged. BEFORE triggers make the new name visible, even
// for constraints originally created inline with the table.
export function renamedChecks(table: string, column: ColumnIR, target: string, name: string) {
  if (!column.constraints) return []
  return [
    ...triggers(table, column).map(t => 'DROP TRIGGER IF EXISTS ' + quote(t.name)),
    ...triggers(target, { ...column, name }).map(t => t.sql),
  ]
}
