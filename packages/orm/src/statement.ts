// The app provides SQL. Mofu owns transaction boundaries. In particular,
// SQLocal's exec() accepts a whole script and SQLite considers COMMIT
// read-only. Validate the app statement before handing it to any adapter.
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
