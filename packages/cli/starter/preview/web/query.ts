import type { Reader, Table } from '@mofu-sync/orm'
import type { State } from '@mofu-sync/orm/live'
import * as model from './generated/mofu.ts'

export type Database = Awaited<ReturnType<typeof model.open>>

function format(value: unknown) {
  if (value === null) return 'NULL'
  if (value instanceof Uint8Array) return value.length + ' bytes'
  const text = String(value)
  if (text.length <= 160) return text
  const end = /[\uD800-\uDBFF]/.test(text[159]!) ? 161 : 160
  return text.slice(0, end) + (text.length > end ? '…' : '')
}

function preview<Row extends object, Defaults extends keyof Row>(table: Table<Row, Defaults>) {
  const columns = table.spec.columns.map(c => c.name)
  return {
    name: table.name,
    // Read the count and sample at the same SQLite snapshot.
    async read(tx: Reader) {
      const query = tx.from(table)
      const count = await query.count()
      const sample = await query.limit(20).all()
      const rows = sample.map(row => columns.map(name => format(row[name as keyof Row])))
      const info = count + (count === 1 ? ' row' : ' rows') + (count > rows.length ? ' · showing ' + rows.length : '')
      return { columns, rows, info }
    },
  }
}

export const tables = [
  // sample
]

type Grid = Awaited<ReturnType<(typeof tables)[number]['read']>>
export function grid(state: State<Grid>): Grid {
  if (state.state === 'ready') return state.value
  return { columns: [], rows: [], info: state.state === 'error' ? String(state.error) : 'Loading…' }
}
