// One actor, four independently built SDKs. The relay refuses upgrades
// and counts attempts, including ones that an SDK silently retries.
import assert from 'node:assert/strict'
import { run } from './fieldbook.ts'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { notes } from './host.ts'
import { ColorCode } from '../../examples/fieldbook/color/index.ts'
import { open, pages, space, stock } from '../../examples/fieldbook/generated/mofu.ts'
import { OrderedList } from '../../packages/ordered-list/src/index.ts'
import { RichText } from '../../packages/rich-text/src/index.ts'
import { GeoPoint } from '../../packages/spatial/src/index.ts'
import { sqlite } from '../../packages/orm/src/node.ts'

const room = crypto.randomUUID()
const host = await notes(true)
let sockets = 0
const requests = new Map<string, number>()
const relay = createServer((req, res) => {
  const token = req.headers.authorization?.slice(7)
  if (req.method === 'POST' && token) requests.set(token, 1 + (requests.get(token) ?? 0))
  const remote = request(
    new URL(req.url!, host.server),
    {
      method: req.method,
      // An untrusted header must never give the reader rights.
      headers: { ...req.headers, host: new URL(host.server).host, 'mofu-installation': 'desktop' },
    },
    (response) => {
      res.writeHead(response.statusCode!, response.headers)
      response.pipe(res)
    },
  )
  remote.on('error', (error) => res.destroy(error))
  req.pipe(remote)
})
relay.on('upgrade', (_req, socket) => {
  sockets++
  socket.destroy()
})
relay.listen(0, '127.0.0.1')
await once(relay, 'listening')
const server = 'http://127.0.0.1:' + (relay.address() as AddressInfo).port + '/sync'
const database = sqlite()
try {
  const response = await fetch(new URL('/prepare/' + room, server))
  assert.equal(await response.text(), 'ok')
  const db = await open({ database, identity: 'demo', server, token: async () => 'reader', pollInterval: false })
  try {
    const actor = db.actor(space, room)
    const sync = () => actor.sync({ signal: AbortSignal.timeout(10_000) })
    await db.insert(pages, {
      id: 'one',
      title: 'shared',
      body: new RichText().insert(0, 'A😀B'),
      space: room,
      checklist: new OrderedList().append('a').append('b').append('c'),
      location: new GeoPoint(0, 179.99),
      accent: new ColorCode('#1A2B3C'),
    })
    await sync()
    for (const program of ['swift', 'gradle', 'cargo'] as const) await run(program, server, room)
    await sync()
    const page = (await db.from(pages).first())!
    assert.equal(page.body.text, 'A😀B🐈東京🦀')
    assert.deepEqual(page.body.runs, [
      { text: 'A', marks: { bold: 'yes' } },
      { text: '😀', marks: { link: '/url' } },
      { text: 'B', marks: { italic: 'yes' } },
      { text: '🐈東京🦀', marks: {} },
    ])
    assert.deepEqual(page.checklist.values, ['beta', 'a'])
    assert.equal(page.location?.longitude, 179.99)
    assert.equal(page.accent?.hex, '#1122FF')
    const item = (await db.from(stock).first())!
    assert.equal(item.quantity.remaining, 4)
    assert.deepEqual(
      ['phone', 'tablet', 'desktop'].map((x) => item.quantity.available(x)),
      [2, 0, 2],
    )
    for (const token of ['phone', 'tablet', 'desktop', 'reader']) assert.ok(requests.get(token))
    assert.equal(sockets, 0)
    console.log('TS → Swift → Kotlin → Rust → TS.', page.body.text, 'Stock', item.quantity.remaining, 'WebSocket attempts', sockets)
  } finally {
    db.close()
  }
} finally {
  await database.close()
  relay.close()
  relay.closeAllConnections()
  await host.close()
}
