import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash, randomBytes } from 'node:crypto'
import { adds, breaks, manifestOf, digest, encode, sha256, type Manifest } from '../src/index.ts'

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex')

const small: Manifest = {
  actor: 'a',
  tables: [
    { name: 't', key: ['id'], columns: [{ name: 'id', type: 'text', nullable: false, representation: 'value' }], paged: false },
  ],
}

test('a small manifest is these bytes', () => {
  // actor "a"; one table: name "t", key "id", one column (name "id", type 3, representation 1).
  assert.equal(hex(encode(small)), '0a0161' + '1211' + '0a0174' + '12026964' + '1a08' + '0a026964' + '1003' + '2001')
})

test('every field is written, and a default is left out', () => {
  const m: Manifest = {
    actor: 'a',
    tables: [
      {
        name: 't',
        key: ['p', 'q'],
        columns: [{ name: 'n', type: 'blob', nullable: true, representation: 'payload', format: 'yjs' }],
        partitionBy: 'p',
        paged: true,
        parent: { table: 'u', by: ['p'] },
      },
    ],
  }
  assert.equal(
    hex(encode(m)),
    '0a0161' +
      '1226' +
      '0a0174' +
      '120170' +
      '120171' +
      '1a0e' +
      '0a016e' +
      '1004' +
      '1801' +
      '2005' +
      '2a03796a73' +
      '220170' +
      '2801' +
      '3206' +
      '0a0175' +
      '120170',
  )
})

test('an attachment column is marked, and one that is not is written as before', () => {
  const t = small.tables[0]!
  const file = { name: 'file', type: 'text', nullable: true, representation: 'value' } as const
  const marked: Manifest = { actor: 'a', tables: [{ ...t, columns: [{ ...file, attachment: true }] }] }
  // name "file", type 3, nullable, representation 1, attachment.
  assert.equal(
    hex(encode(marked)),
    '0a0161' + '1217' + '0a0174' + '12026964' + '1a0e' + '0a0466696c65' + '1003' + '1801' + '2001' + '3001',
  )
  assert.equal(
    digest({ actor: 'a', tables: [{ ...t, columns: [{ ...file, attachment: false }] }] }),
    digest({ actor: 'a', tables: [{ ...t, columns: [file] }] }),
  )
})

test('the order tables and columns are declared in changes nothing; the order of a key does', () => {
  const two: Manifest = {
    actor: 'a',
    tables: [
      {
        name: 'b',
        key: ['x', 'y'],
        columns: [
          { name: 'x', type: 'text', nullable: false, representation: 'value' },
          { name: 'y', type: 'text', nullable: false, representation: 'value' },
        ],
        paged: false,
      },
      small.tables[0]!,
    ],
  }
  const turned: Manifest = {
    actor: 'a',
    tables: [two.tables[1]!, { ...two.tables[0]!, columns: two.tables[0]!.columns.toReversed() }],
  }
  assert.equal(digest(two), digest(turned))
  const otherKey: Manifest = { actor: 'a', tables: [{ ...two.tables[0]!, key: ['y', 'x'] }, two.tables[1]!] }
  assert.notEqual(digest(two), digest(otherKey))
})

test('a digest is 8 bytes in hex, and any change to what is agreed changes it', () => {
  const d = digest(small)
  assert.match(d, /^[0-9a-f]{16}$/)
  const t = small.tables[0]!
  const c = t.columns[0]!
  for (const other of [
    { ...small, actor: 'b' },
    { ...small, tables: [{ ...t, paged: true }] },
    { ...small, tables: [{ ...t, partitionBy: 'id' }] },
    { ...small, tables: [{ ...t, columns: [{ ...c, representation: 'counter' as const }] }] },
    { ...small, tables: [{ ...t, columns: [{ ...c, nullable: true }] }] },
    { ...small, tables: [{ ...t, columns: [{ ...c, type: 'blob' as const }] }] },
    { ...small, tables: [] },
  ])
    assert.notEqual(digest(other), d)
})

test("the SHA-256 written out here is Node's, at every length around a block", () => {
  for (const length of [0, 1, 3, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 1000, 70000]) {
    const bytes = randomBytes(length)
    assert.equal(Buffer.from(sha256(bytes)).toString('hex'), createHash('sha256').update(bytes).digest('hex'), `length ${length}`)
  }
  assert.equal(
    Buffer.from(sha256(new TextEncoder().encode('abc'))).toString('hex'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  )
})

test('a digest is the first 8 bytes of the SHA-256 of the message', () => {
  assert.equal(digest(small), createHash('sha256').update(encode(small)).digest('hex').slice(0, 16))
})

test('a manifest that only adds tables and columns that may be null can read what was written under the older', () => {
  const column = (name: string, more: object = {}) => ({
    name,
    type: 'text' as const,
    nullable: false,
    representation: 'value' as const,
    ...more,
  })
  const table = (columns: ReturnType<typeof column>[], more: object = {}) => ({
    name: 't',
    key: ['id'],
    paged: false,
    columns,
    ...more,
  })
  const of = (...tables: ReturnType<typeof table>[]) => ({ actor: 'a', tables })
  const was = of(table([column('id'), column('x')]))
  assert.ok(adds(was, was))
  assert.ok(
    adds(was, of(table([column('new', { nullable: true }), column('id'), column('x')]), { ...table([column('id')]), name: 'u' })),
  )
  for (const now of [
    of(table([column('id')])),
    of(table([column('id'), column('x'), column('new')])),
    of(table([column('id'), column('x', { representation: 'counter' })])),
    of(table([column('id'), column('x', { nullable: true })])),
    of(table([column('id'), column('x')], { paged: true })),
    of({ ...table([column('id'), column('x')]), name: 'u' }),
    { ...was, actor: 'b' },
  ])
    assert.ok(!adds(was, now), JSON.stringify(now))
})

test('what an older app could not live with is said, each in a line', () => {
  const column = (name: string, more: object = {}) => ({
    name,
    type: 'text' as const,
    nullable: false,
    representation: 'value' as const,
    ...more,
  })
  const was = {
    actor: 'a',
    tables: [
      {
        name: 't',
        key: ['id'],
        paged: false,
        columns: [column('id'), column('x'), column('n', { type: 'integer' }), column('gone', { nullable: true })],
      },
      { name: 'old', key: ['id'], paged: false, columns: [column('id')] },
      {
        name: 'c',
        key: ['id'],
        paged: true,
        partitionBy: 'room',
        parent: { table: 't', by: ['t'] },
        columns: [column('id'), column('room'), column('t')],
      },
    ],
  }
  const now = {
    actor: 'a',
    tables: [
      {
        name: 't',
        key: ['id', 'x'],
        paged: false,
        columns: [
          column('id'),
          column('x', { nullable: true }),
          column('n', { type: 'integer', representation: 'counter' }),
          column('must'),
          column('may', { nullable: true }),
        ],
      },
      { name: 'c', key: ['id'], paged: false, columns: [column('id'), column('room'), column('t')] },
      { name: 'added', key: ['id'], paged: false, columns: [column('id')] },
    ],
  }
  assert.deepEqual(breaks(was, now), [
    '"t" had the key (id), and has (id, x)',
    '"t"."x" was text not null, and is text',
    '"t"."n" was integer not null, and is integer not null, a counter',
    '"t"."gone" is synced no more',
    '"t"."must" is new and may not be null: an older app makes rows without it',
    '"old" is synced no more',
    '"c" was partitioned by "room", and is not partitioned',
    '"c" was held by the page, and is held whole',
    'a row of "c" followed "t" by (t), and follows no row',
  ])
  assert.deepEqual(breaks(was, { ...was, actor: 'b' }), ['the sync actor was "a", and is "b"'])
  assert.deepEqual(breaks(was, { ...was, tables: [...was.tables, now.tables[2]!] }), [])
})

test('every manifest the examples commit is read as one, and what the command writes is read back', async () => {
  const { readdirSync, readFileSync } = await import('node:fs')
  for (const example of ['workspace', 'inbox', 'notes', 'fieldbook', 'quickstart', 'todos', 'calendar']) {
    const from = new URL(`../../../examples/${example}/sync/`, import.meta.url)
    const names = readdirSync(from).filter((n) => n.endsWith('.json') && !n.endsWith('.ir.json') && n !== 'dependencies.json')
    const schema = JSON.parse(readFileSync(new URL('schema.ir.json', from), 'utf8'))
    const actors = new Set(schema.tables.flatMap((table: { sync?: { actor: string } }) => (table.sync ? [table.sync.actor] : [])))
    assert.ok(actors.size)
    assert.deepEqual(new Set(names), new Set([...actors].map((actor) => actor + '.json')))
    for (const name of names) {
      const held = JSON.parse(readFileSync(new URL(name, from), 'utf8'))
      assert.deepEqual(manifestOf(held), held)
      assert.equal(held.actor + '.json', name)
    }
  }
  assert.throws(() => manifestOf(null), /not a manifest: it is not an object/)
  assert.throws(() => manifestOf({ actor: 'a', tables: [null] }), /table 0 is not an object/)
})
