import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { relayed, relayMax, rowMax } from '@mofu-sync/definition'
import { Table } from '../src/rows.ts'
import { nodeSql } from './node.ts'

// The sizes every implementation counts alike: /vectors/sizes.

type Sized = { type: 'text' | 'integer' | 'real' | 'null' | 'blob'; value?: string | number | null; hex?: string; repeat?: number }
const read = (name: string) => JSON.parse(readFileSync(new URL(`../../../vectors/sizes/${name}`, import.meta.url), 'utf8'))
const row = read('row.json') as { limit: number; values: (Sized & { bytes: number })[]; rows: { columns: Sized[]; bytes: number; fits: boolean }[] }
const relay = read('relay.json') as { limit: number; values: { value: unknown; bytes: number }[] }

/** As the actor is sent it: bytes in base64. */
const sent = ({ type, value, hex, repeat = 1 }: Sized) => (type === 'blob' ? Buffer.from(hex!.repeat(repeat), 'hex').toString('base64') : type === 'text' ? (value as string).repeat(repeat) : value!)
const size = (columns: Sized[]) => {
  const table = new Table(nodeSql(new DatabaseSync(':memory:')), {
    name: 't', key: [], paged: false,
    columns: columns.map((c, i) => ({ name: `c${i}`, type: c.type === 'null' ? 'text' : c.type, nullable: true, representation: 'value' as const })),
  })
  return table.size(Object.fromEntries(columns.map((c, i) => [`c${i}`, sent(c)])))
}

test('a row is counted as the vectors say', () => {
  assert.equal(row.limit, rowMax)
  for (const v of row.values) assert.equal(size([v]), v.bytes, JSON.stringify(v))
  for (const r of row.rows) assert.deepEqual([size(r.columns), size(r.columns) <= rowMax], [r.bytes, r.fits])
})

test('what is relayed is counted as the vectors say', () => {
  assert.equal(relay.limit, relayMax)
  for (const v of relay.values) assert.equal(relayed(v.value), v.bytes, JSON.stringify(v.value))
})
