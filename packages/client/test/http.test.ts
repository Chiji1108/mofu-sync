import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { manifest } from '../../durable-objects/test/manifest.ts'
import { until } from '../../durable-objects/test/host.ts'
import { App, host, lines, stopAll } from './app.ts'
import { mofu, type Mofu } from '../src/mofu.ts'
import { definitionOf, nodeDatabase } from './node.ts'
import { schema } from './tables.ts'
import { fromDevice } from '@mofu-sync/definition/wire'

after(stopAll)
test('only POST, including a lost acknowledgement, a new token, a page and an offline edit', async () => {
  const h = await host({ partBytes: 1000, pageSize: { lines: 3 } })
  const app = new App(h, 'alex')
  await h.tell('insert', { rows: 20, size: 400 })
  await h.tell('lines', { room: 'blue', rows: 6 })
  let socketAttempts = 0,
    requests = 0,
    tokens = 0,
    pushes = 0
  const written = new Set<() => void>()
  let away = false
  app.sync = (await mofu(
    {
      database: {
        ...nodeDatabase(() => app.db),
        committed: (l) => (written.add(l), () => void written.delete(l)),
        alone: (run) => run(),
      },
      schema,
      definitions: [definitionOf(manifest.tables)],
      identity: 'alex',
      server: 'http://' + h.at + '/sync',
      token: async () => {
        tokens++
        return 'alex'
      },
      pollInterval: false,
    },
    {
      timing: { linger: 0 },
      socket() {
        socketAttempts++
        throw Error('WebSocket prohibited')
      },
      async fetch(url, init) {
        requests++
        assert.equal(init.method, 'POST')
        if (away) throw Error('offline')
        const b = Buffer.from(await (init.body as Blob).arrayBuffer())
        const next = b.readUInt32BE() + 4
        const push = next < b.length && fromDevice(b.subarray(next + 4)).type === 'push'
        const response = await fetch(url, init)
        if (push && ++pushes === 1) {
          await response.arrayBuffer()
          throw Error('lost reply')
        }
        return response
      },
    },
  )) as unknown as Mofu
  const actor = app.actor
  const release = actor.hold()
  const changed = () => {
    for (const l of written) l()
  }
  await until('snapshot', () => actor.connection.current === 'synced')
  assert.equal(app.rows.length, 20)
  const at = actor.partition(lines, 'blue')
  await at.loadNewest({ signal: AbortSignal.timeout(5000) })
  assert.equal(app.lines('blue').length, 3)
  away = true
  app.make('offline')
  app.write("update tasks set votes=votes+3 where id='offline'")
  changed()
  await until('offline', () => actor.connection.current === 'offline')
  away = false
  actor.retry()
  await actor.waitForPendingWrites({ signal: AbortSignal.timeout(5000) })
  assert.equal(app.rows.find((r) => r.id === 'offline')?.votes, 3)
  assert.equal(await h.tell('version'), 28)
  assert.equal(pushes, 1)
  await h.tell('insert', { from: 20, rows: 1 })
  actor.retry()
  await until('delta', () => app.rows.length === 22)
  assert.equal(requests, tokens)
  assert.equal(socketAttempts, 0)
  release()
})

test('a new sync ticket respects the HTTP retry deadline before making a second request', async () => {
  const h = await host({})
  const app = new App(h, 'alex')
  const times: number[] = []
  app.sync = (await mofu(
    {
      database: {
        ...nodeDatabase(() => app.db),
        committed: () => () => {},
        alone: run => run(),
      },
      schema,
      definitions: [definitionOf(manifest.tables)],
      identity: 'alex',
      server: 'http://' + h.at + '/sync',
      token: async () => 'alex',
      pollInterval: false,
    },
    {
      timing: { linger: 0 },
      async fetch(url, init) {
        times.push(Date.now())
        if (times.length === 1) return new Response(null, { status: 503, headers: { 'Retry-After': '1' } })
        return fetch(url, init)
      },
    },
  )) as unknown as Mofu
  const actor = app.actor
  const release = actor.hold()
  try {
    await until('server asks for time', () => actor.connection.current === 'offline')
    await actor.sync({ signal: AbortSignal.timeout(5000) })
    assert.ok(times.length >= 2)
    assert.ok(times[1]! - times[0]! >= 1_000)
  } finally {
    release()
  }
})
