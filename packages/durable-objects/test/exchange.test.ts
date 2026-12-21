import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import { fromActor } from '@mofu-sync/definition/wire'
import type { FromDevice, Hello, Push, Welcome } from '@mofu-sync/server'
import { exchangeType } from '../src/exchange.ts'
import { Client, Host, plain, until } from './host.ts'

const first: Hello = {
  type: 'hello',
  client: 'watch',
  account: 'alex',
  contract: '01',
  actor: null,
  syncedIdentity: null,
  cursor: null,
}
const resume = (welcome: Welcome, cursor: number): Hello => ({
  ...first,
  actor: welcome.actor,
  syncedIdentity: welcome.identity,
  cursor,
})
const post = (host: Host, body: Uint8Array, who = 'alex') =>
  fetch(`http://${host.at}/`, {
    method: 'POST',
    headers: { 'content-type': exchangeType, ...(who && { authorization: `Bearer ${who}` }) },
    body,
  })
const frame = (m: FromDevice) => {
  const data = plain.fromDevice(m)
  const prefix = Buffer.alloc(4)
  prefix.writeUInt32BE(data.length)
  return Buffer.concat([prefix, data])
}
async function visit(h: Host, ...messages: FromDevice[]) {
  const r = await post(h, Buffer.concat(messages.map(frame)))
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('cache-control'), 'no-store')
  const bytes = Buffer.from(await r.arrayBuffer())
  const result = []
  for (let n = 0; n < bytes.length;) {
    const length = bytes.readUInt32BE(n)
    n += 4
    assert.ok(n + length <= bytes.length)
    result.push(fromActor(bytes.subarray(n, n + length)))
    n += length
  }
  return result
}

test('a short visit takes a snapshot in parts, pushes exactly once and asks for a page, beside a live socket', async (t) => {
  const h = await new Host(mkdtempSync(`${tmpdir()}/exchange-`)).start()
  const other = new Client(h, 'other', 'alex')
  t.after(async () => {
    other.disconnect()
    await h.stop()
    rmSync(h.folder, { recursive: true })
  })
  const push: Push = {
    type: 'push',
    batch: 1,
    ops: [
      {
        seq: 1,
        table: 'tasks',
        key: ['one'],
        kind: 'insert',
        gen: '0022334455667788',
        seen: 0,
        values: { id: 'one', title: 'hello', votes: 0, state: 'open' },
      },
    ],
  }
  await h.tell('mode', { limits: { partBytes: 1000 } }).catch(() => {})
  await h.tell('insert', { rows: 25, size: 400 })
  await other.settle()
  const all = await visit(h, first, push)
  const welcome = all[0] as Welcome
  assert.equal(welcome.type, 'welcome')
  assert.equal(welcome.fullResync, true)
  assert.ok(all.length > 4)
  assert.equal(all.flatMap((m) => (m.type === 'changes' ? m.changes : [])).length, 25)
  assert.equal(await h.tell('version'), 25)
  const hello = resume(welcome, 25)
  const sent = await visit(h, hello, push)
  assert.deepEqual(sent.at(-1)?.results, [[1, 'applied']])
  await until('a socket hears what a watch wrote', () => other.rows.has('one'))
  const again = await visit(h, hello, push)
  assert.equal(again[0]?.lastBatch, 1)
  assert.deepEqual(again.at(-1)?.results, [[1, 'applied']])
  assert.equal(await h.tell('version'), 26)
  await h.tell('lines', { room: 'a', rows: 2 })
  const page = (await visit(h, resume(welcome, 26), { type: 'ask', request: 9, table: 'lines', partition: 'a' })).at(-1)
  assert.equal(page?.type, 'page')
  assert.equal(page?.request, 9)
  assert.equal(page?.rows.length, 2)
  await h.tell('access', { who: 'alex', may: 'write', membership: 'new' })
  const changed = await visit(h, resume(welcome, 28), {
    ...push,
    batch: 2,
    ops: [{ seq: 2, table: 'tasks', key: ['one'], kind: 'delete', gen: '0022334455667788' }],
  })
  assert.equal(changed[0]?.fullResync, true)
  assert.equal(await h.tell('version'), 29)
})

test('a short visit requires authentication, a hello and valid framing', async (t) => {
  const h = await new Host(mkdtempSync(`${tmpdir()}/exchange-`)).start()
  t.after(async () => {
    await h.stop()
    rmSync(h.folder, { recursive: true })
  })
  assert.equal((await post(h, frame(first), '')).status, 401)
  assert.deepEqual(await visit(h, { ...first, account: 'someone else' }), [{ type: 'refused', reason: 'unauthenticated' }])
  for (const body of [
    Buffer.alloc(0),
    frame(first).subarray(0, 6),
    frame({ type: 'next' }),
    Buffer.concat([frame(first), frame(first)]),
  ]) {
    assert.equal((await post(h, body)).status, 400)
  }
})

test('a notification socket coexists with the writer, receives no rows, and loses access before invalidation', async (t) => {
  const h = await new Host(mkdtempSync(`${tmpdir()}/exchange-`)).start()
  const other = new Client(h, first.client, first.account)
  const socket = new WebSocket(`ws://${h.at}/?as=alex&notify`)
  t.after(async () => {
    other.disconnect()
    socket.close()
    await h.stop()
    rmSync(h.folder, { recursive: true })
  })
  socket.binaryType = 'arraybuffer'
  const seen: string[] = []
  socket.onmessage = ({ data }) => seen.push(typeof data === 'string' ? data : fromActor(new Uint8Array(data)).type)
  await other.settle()
  await until('connection', () => socket.readyState === WebSocket.OPEN)
  socket.send(plain.fromDevice(first))
  await until('notification handshake', () => seen.includes('welcome'))
  await h.tell('insert', { rows: 12, size: 500 })
  await until('a single wake-up and ordinary rows', () => seen.includes('changed') && other.rows.size === 12)
  socket.send('ping')
  await until('pong', () => seen.includes('pong'))
  await h.tell('access', { who: 'alex', then: true })
  await until('revoked', () => socket.readyState === WebSocket.CLOSED)
  assert.deepEqual(seen, ['welcome', 'changed', 'pong', 'refused'])
})
