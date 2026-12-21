import type { SQLValue } from './table.ts'

export function reentry() {
  return new Error('This operation would wait for its own transaction callback. Use the supplied tx or reader inside the callback. Export and close after it finishes.')
}

// Mofu owns transaction boundaries. Validate each app statement before
// handing it to an adapter, even for a read transaction.
const leading = /^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/
const control = /^(?:BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE|ATTACH|DETACH)\b/i
const inspection =
  /^PRAGMA\s+(?:main\.)?(?:[a-z_]+|(?:table_info|table_xinfo|index_list|index_info|index_xinfo|foreign_key_list)\s*\([^)]*\))\s*;?\s*$/i
const terminator = /'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\/|;/g

export function statement(sql: string, read = false): string {
  const start = sql.replace(leading, '')
  if (read && !/^(?:SELECT|WITH|VALUES|EXPLAIN|PRAGMA)\b/i.test(start)) {
    throw new Error('Read requests accept SELECT or WITH statements')
  }
  if (sql.includes('\0') || !start || control.test(start) || (/^PRAGMA\b/i.test(start) && !inspection.test(start))) {
    throw new Error('Mofu manages SQLite transactions and connection settings')
  }
  if (sql.includes(';')) {
    for (const token of sql.matchAll(terminator)) {
      if (token[0] !== ';') continue
      if (!token.index || sql.slice(token.index + 1).replace(leading, '')) throw new Error('Expected one SQLite statement')
      return sql.slice(0, token.index + 1)
    }
  }
  return sql
}

/** Keep raw SQL usable in transactions and requests. Tagged substitutions
 * are bound values, including strings containing quotes and semicolons. */
export function bound<T>(execute: (sql: string, args?: SQLValue[]) => T) {
  function run(statement: string, args?: SQLValue[]): T
  function run(parts: TemplateStringsArray, ...args: SQLValue[]): T
  function run(statement: string | TemplateStringsArray, ...args: (SQLValue | SQLValue[] | undefined)[]): T {
    if (typeof statement === 'string') {
      const values = args[0]
      if (values !== undefined && !Array.isArray(values)) throw new Error('Pass SQL arguments in an array')
      return execute(statement, values)
    }
    return execute(statement.join('?'), args.map(value => {
      if (value === undefined || Array.isArray(value)) throw new Error('Only bind SQLite values')
      return value
    }))
  }
  return run
}
