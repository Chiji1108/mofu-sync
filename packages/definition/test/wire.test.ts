import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Change, FromActor, FromDevice } from '../src/messages.ts'
import { create, toBinary, type MessageInitShape } from '@bufbuild/protobuf'
import { FromDeviceSchema, type OperationSchema } from '../src/gen/mofu/v1/sync_pb.js'
import { encoder, fromActor, fromDevice } from '../src/wire.ts'

// Every message, written as the bytes a socket carries and read back: it is what it was.

const manifest = { tables: [{ name: 'notes', columns: [{ name: 'id', type: 'text' }, { name: 'title', type: 'text' }, { name: 'n', type: 'integer' }, { name: 'ratio', type: 'real' }, { name: 'doc', type: 'blob' }, { name: 'tags', type: 'text' }] }] }
const wire = encoder(manifest)
const gen = (n: number) => n.toString(16).padStart(16, '0')
const doc = Buffer.from([0, 1, 2, 250, 251, 252, 253]).toString('base64')

const devices: FromDevice[] = [
  { type: 'hello', contract: '00ff10a1b2c3d4e5', client: 'c1', account: 'alice', actor: null, cursor: null, syncedIdentity: null },
  { type: 'hello', contract: '', client: 'c1', account: 'alice', actor: 'a', cursor: 0, syncedIdentity: '["alice","m1"]' },
  { type: 'next' },
  {
    type: 'push',
    batch: 3,
    own: [[4, 6], [9, 9]],
    ops: [
      { seq: 1, table: 'notes', key: ['n1'], gen: gen(1), kind: 'insert', values: { id: 'n1', title: 'あ title', n: -5, ratio: 0.25, doc, tags: null }, seen: 12, at: 1797000000123 },
      { seq: 2, table: 'notes', key: ['n2'], gen: gen(2), kind: 'insert', values: { id: 'n2', title: '', n: 0, ratio: 1.5, doc: null, tags: '["a"]' }, after: gen(7), seen: 0, parent: gen(8) },
      { seq: 3, table: 'notes', key: ['n1'], gen: gen(1), kind: 'update', at: 5, values: { title: { value: 'b', base: 12, on: 3 }, tags: { value: null, base: 0 } }, amounts: { n: { amount: -2 }, ratio: { amount: 0.5, on: 1 } }, payloads: { doc: { payload: doc, on: 2 } }, elements: { tags: { added: ['x', 1], removed: [2.5], on: 4 } }, entries: { tags: { set: { a: 'x', b: 1, c: 2.5, d: true, e: false, f: null, __proto__: 'own' } as Record<string, string | number | boolean | null>, removed: ['g', ''], on: 4 }, title: { set: {}, removed: [] } } },
      { seq: 4, table: 'other', key: ['k', 2], gen: gen(3), kind: 'update' },
      { seq: 5, table: 'notes', key: ['n2'], gen: gen(2), kind: 'delete', atomic: 4 },
    ],
  },
  { type: 'push', batch: 0, ops: [] },
  { type: 'ask', request: 1, table: 'notes', partition: null },
  { type: 'ask', request: 2, table: 'notes', partition: 'p', before: 40 },
  { type: 'ask', request: 3, table: 'notes', partition: 7, after: 0 },
  { type: 'ask', request: 4, table: 'notes', keys: [['a'], ['b', 2]] },
  { type: 'say', speaker: 2, presence: { typing: true, in: ['x'] } },
  { type: 'say', speaker: 0, presence: null },
  { type: 'say', event: 'cheer' },
  { type: 'attach', id: '00112233445566778899aabbccddeeff', size: 20971520, mediaType: 'video/mp4' },
]

const changes: Change[] = [
  { table: 'notes', key: ['n1'], gen: gen(1), kind: 'insert', arrival: 4, values: { id: 'n1', title: 'a', n: 1, ratio: 2.5, doc, tags: null }, versions: { title: 9 }, restarted: { doc: 8 }, gens: [gen(5), gen(6)] },
  { table: 'notes', key: ['n2'], gen: gen(2), kind: 'insert', arrival: 0, values: { id: 'n2', title: '', n: 0, ratio: 1.5, doc: null, tags: '[]' } },
  { table: 'notes', key: ['n1'], gen: gen(1), kind: 'update', values: { n: 9007199254740991 }, versions: { n: 11 } },
  { table: 'other', key: [1, 'b'], gen: gen(3), kind: 'delete' },
]
const actors: FromActor[] = [
  { type: 'welcome', actor: 'a1', identity: 'alice', version: 12, lastBatch: 0, fullResync: true },
  { type: 'welcome', actor: 'a1', identity: '["alice","m"]', version: 0, lastBatch: 3, fullResync: false },
  { type: 'incompatible' },
  { type: 'refused', reason: 'unauthenticated' },
  { type: 'refused', reason: 'refused' },
  { type: 'refused', reason: 'ended' },
  { type: 'changes', changes, version: 20 },
  { type: 'changes', changes: [], after: 0, version: 20, caughtUp: true, batch: { number: 3, after: 0, version: 20 }, results: [[1, 'applied'], [2, 'rejected', 'too long'], [3, 'gone'], [4, 'reset']] },
  { type: 'changes', changes: changes.slice(0, 1), after: 7, version: 9, more: true },
  { type: 'changes', changes: [], after: 7, version: 9, caughtUp: true, batch: { number: 0, after: 0, version: 0 }, results: [] },
  { type: 'page', request: 2, rows: changes.slice(0, 2) as Extract<Change, { kind: 'insert' }>[], ranges: [{ partition: null, after: 0 }, { partition: 'p', after: 3, through: 9 }], version: 20, gone: [] },
  { type: 'page', request: 3, rows: [], ranges: [], version: 0, gone: [['x'], [1, 'y']] },
  { type: 'said', connection: 3, identity: 'bob', speaker: 1, presence: { typing: true } },
  { type: 'said', connection: 3, identity: 'bob', speaker: 0, presence: null },
  { type: 'said', identity: 'bob', event: { cheer: 1 } },
  { type: 'said', identity: null, event: 'deployed' },
  { type: 'attached', id: '00112233445566778899aabbccddeeff', stored: true },
  { type: 'attached', id: '00112233445566778899aabbccddeeff', upload: 'u1' },
  { type: 'attached', id: '00112233445566778899aabbccddeeff', refused: 'too large' },
  { type: 'attached', id: '00112233445566778899aabbccddeeff', refused: 'taken' },
  { type: 'stored', id: '00112233445566778899aabbccddeeff' },
]

test('what a device sends is read back as it was', () => {
  for (const m of devices) assert.deepEqual(fromDevice(wire.fromDevice(m)), m)
})
test('what an actor sends is read back as it was', () => {
  for (const m of actors) assert.deepEqual(fromActor(wire.fromActor(m)), m)
})
test('rows sent to many are written once, and each message has its own end', () => {
  const one = wire.fromActor({ type: 'changes', changes, after: 1, version: 2 })
  const other = wire.fromActor({ type: 'changes', changes, after: 1, version: 2, caughtUp: true, batch: { number: 1, after: 1, version: 2 }, results: [[1, 'applied']] })
  assert.deepEqual(fromActor(one), { type: 'changes', changes, after: 1, version: 2 })
  assert.deepEqual(fromActor(other).type === 'changes' && (fromActor(other) as { results?: unknown }).results, [[1, 'applied']])
})
test('a number too large for a 64-bit integer, or one a double does not hold exactly, is sent as the double it is', () => {
  for (const n of [1e20, -1e20, 2 ** 53, 2 ** 63, Number.MAX_VALUE, 0.1, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER]) {
    const m: FromActor = { type: 'page', request: 1, rows: [], ranges: [{ partition: n, after: 0 }], version: 0, gone: [] }
    assert.deepEqual(fromActor(wire.fromActor(m)), m)
  }
})
test('an operation that says an integer outside the range of a synced integer is said to be unread, and the others of its push are read', () => {
  // A client in another language can say these: a number here would hold another in their place.
  const op = (seq: bigint, kind: MessageInitShape<typeof OperationSchema>['kind']) => ({ seq, table: 0, key: { values: [{ kind: { case: 'text' as const, value: 'k' } }] }, gen: new Uint8Array(8), kind })
  const int = (value: bigint) => ({ kind: { case: 'integer' as const, value } })
  for (const n of [2n ** 53n, 2n ** 53n + 1n, -(2n ** 53n), 2n ** 63n - 1n, -(2n ** 63n)]) {
    const said = create(FromDeviceSchema, {
      message: {
        case: 'push',
        value: {
          batch: 3n,
          names: [{ table: 'notes', columns: ['n', 'tags'] }],
          operations: [
            op(1n, { case: 'update', value: { writes: [{ column: 0, kind: { case: 'assign', value: { value: int(n), base: 0n } } }] } }),
            op(2n, { case: 'update', value: { writes: [{ column: 1, kind: { case: 'elements', value: { added: [], removed: [int(n)] } } }] } }),
            op(3n, { case: 'update', value: { at: n, writes: [] } }),
            { ...op(4n, { case: 'delete', value: {} }), key: { values: [int(n)] } },
            op(5n, { case: 'update', value: { writes: [{ column: 0, kind: { case: 'assign', value: { value: int(2n ** 53n - 1n), base: 0n } } }] } }),
          ],
        },
      },
    })
    const m = fromDevice(toBinary(FromDeviceSchema, said))
    assert.ok(m.type === 'push')
    assert.deepEqual(m.unread, [1, 2, 3, 4].map((seq) => ({ seq, unread: 'an integer outside the range of a synced integer' })))
    assert.deepEqual(m.ops.map((o) => [o.seq, o.kind === 'update' && o.values]), [[5, { n: { value: Number.MAX_SAFE_INTEGER, base: 0 } }]])
  }
  // Outside an operation it is no message.
  const ask = create(FromDeviceSchema, { message: { case: 'ask', value: { request: 1n, table: 't', of: { case: 'partition', value: { partition: int(2n ** 53n) } } } } })
  assert.throws(() => fromDevice(toBinary(FromDeviceSchema, ask)), /outside the range/)
})
test('bytes that are no message are refused', () => {
  assert.throws(() => fromDevice(new Uint8Array([255, 255, 255])))
  assert.throws(() => fromActor(new Uint8Array()))
  assert.throws(() => fromDevice(new Uint8Array()))
})
