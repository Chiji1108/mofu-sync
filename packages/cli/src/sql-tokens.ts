// Keep SQL literals, quoted identifiers and comments intact. SQLite
// checks the grammar. Callers only need the original spelling and offset.
export function sqlTokens(sql: string) {
  const scan = /\s+|--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|:[a-zA-Z_][a-zA-Z_0-9]*|[a-zA-Z_\u0080-\uffff][\w$\u0080-\uffff]*|>=|<=|==|!=|<>|./g
  return sql.matchAll(scan)
}
