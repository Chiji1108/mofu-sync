import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { rowMax } from '@mofu-sync/definition'
import { sizeOf } from '../src/table.ts'

// The sizes every implementation counts alike: /vectors/sizes. A device counts in SQL, as its triggers do.

type Sized = { type: 'text' | 'integer' | 'real' | 'null' | 'blob'; value?: string | number | null; hex?: string; repeat?: number }
const row = JSON.parse(readFileSync(new URL('../../../vectors/sizes/row.json', import.meta.url), 'utf8')) as { limit: number; values: (Sized & { bytes: number })[]; rows: { columns: Sized[]; bytes: number; fits: boolean }[] }

const held = ({ type, value, hex, repeat = 1 }: Sized): SQLInputValue =>
  type === 'blob' ? Buffer.from(hex!.repeat(repeat), 'hex') : type === 'text' ? (value as string).repeat(repeat) : type === 'integer' ? BigInt(value as number) : (value as number | null)
const db = new DatabaseSync(':memory:')
const size = (columns: Sized[]) => {
  const named = columns.map((_, i) => `c${i}`)
  const [{ n }] = db.prepare(`select ${named.map(sizeOf).join(' + ')} as n from (select ${named.map((c) => `? as ${c}`).join(', ')})`).all(...columns.map(held)) as [{ n: number }]
  return n
}

test('a row is counted as the vectors say', () => {
  assert.equal(row.limit, rowMax)
  assert.equal(db.prepare('pragma encoding').get()!.encoding, 'UTF-8')
  for (const v of row.values) {
    assert.equal(size([v]), v.bytes, JSON.stringify(v))
    // Of the type it says.
    assert.equal(db.prepare('select typeof(?) as t').get(held(v))!.t, v.type)
  }
  for (const r of row.rows) assert.deepEqual([size(r.columns), size(r.columns) <= rowMax], [r.bytes, r.fits])
})
