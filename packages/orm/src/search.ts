import { type AnyTable, Filter, type Row } from './table.ts'

/** Generated only for a table with a local FTS5 index. Treat the input as
 * a literal phrase even when it contains quotes, operators or punctuation. */
export function searchable<T extends AnyTable>(table: T, match: string, short?: string, count = 1) {
  return Object.assign(table, {
    search(term: string): Filter<Row<T>> {
      if (typeof term !== 'string') throw new TypeError('Search requires a string')
      const filter = (sql: string, args: string[]) => new Filter<Row<T>>({ table: table.name, sql, args })
      if (term === '' || term.includes('\0')) return filter('0', [])
      if (short && term.length < 6 && Array.from(term).length < 3) return filter(short, Array<string>(count).fill(term))
      return filter(match, ['"' + term.replaceAll('"', '""') + (short ? '"' : '"*')])
    },
  })
}
