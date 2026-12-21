import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test, type TestContext } from 'node:test'
import { exchangeType, frame, frames } from '@mofu-sync/definition/exchange'
import { encoder, fromActor } from '@mofu-sync/definition/wire'
import { sqlite } from '@mofu-sync/orm/node'
import { open as openFieldbook, space, stock } from '../../../fieldbook/generated/mofu.ts'
import { syncToken } from '@mofu-sync/orm'
import { person, workspace } from '../src/sync.gen.ts'
import { worker } from './worker.ts'

const bearer = (token: string) => ({ authorization: 'Bearer ' + token })
const wire = encoder({ tables: [] })
async function start(t: TestContext) {
  const { at, db, stop } = await worker(new URL('auth-worker.ts', import.meta.url).pathname, {
    WORKSPACES: 'WorkspaceActor',
    PEOPLE: 'PersonActor',
    SESSIONS: 'Sessions',
    MEANING_INDEX: 'MeaningIndex',
    SPACES: 'Inventory',
  })
  const origin = 'http://' + at
  const sockets = new Set<WebSocket>()
  t.after(async () => {
    for (const ws of sockets) ws.close()
    await stop()
  })
  const call = async (path: string, token?: string, body?: unknown) =>
    fetch(origin + path, {
      method: 'POST',
      headers: { origin, ...(token && bearer(token)), 'content-type': 'application/json' },
      body: body == null ? undefined : JSON.stringify(body),
    })
  const testCall = async (path: string) => {
    const r = await call('/test/' + path)
    assert.equal(r.status, 200, path)
    return r.json()
  }
  const info = { email: 'two-devices@example.test', password: crypto.randomUUID(), name: 'Ada' }
  const up = await call('/api/auth/sign-up/email', undefined, info)
  assert.equal(up.status, 200)
  const {
    user: { id },
  } = (await up.json()) as { user: { id: string } }
  const first = up.headers.get('set-auth-token')!
  assert.ok(first)
  const login = async () => {
    const r = await call('/api/auth/sign-in/email', undefined, info)
    assert.equal(r.status, 200)
    return r.headers.get('set-auth-token')!
  }
  const made = await call('/workspaces', first)
  assert.equal(made.status, 200)
  const { id: group } = (await made.json()) as { id: string }
  const user = 'person/' + id,
    room = 'workspace/' + group
  const issue = async (token: string, path = '/api/mofu/token') => {
    const r = await call(path, token)
    assert.equal(r.status, 200)
    assert.equal(r.headers.get('cache-control'), 'no-store')
    const issued = (await r.json()) as { identity: string; token: string; expiresAt: number; serverTime: number }
    assert.equal(issued.identity, id)
    assert.ok(issued.expiresAt > issued.serverTime)
    return { ...issued, d1: Number(r.headers.get('x-d1-statements')) }
  }
  const hello = (path: string, client: string, cursor?: { actor: string; version: number; identity: string }) =>
    wire.fromDevice({
      type: 'hello',
      contract: (path.startsWith('person/') ? person : path.startsWith('space/') ? space : workspace).digest,
      client,
      account: id,
      actor: cursor?.actor ?? null,
      cursor: cursor?.version ?? null,
      syncedIdentity: cursor?.identity ?? null,
    })
  const socket = async (path: string, token: string, mode: 'normal' | 'pending' | 'notify' = 'normal') => {
    const ws = new WebSocket('ws://' + at + '/sync/' + path + (mode === 'notify' ? '?notify' : ''), [
      'mofu',
      'mofu.token.' + Buffer.from(token).toString('base64url'),
    ])
    sockets.add(ws)
    ws.binaryType = 'arraybuffer'
    const received: ReturnType<typeof fromActor>[] = []
    const close = new Promise<number>((resolve) => ws.addEventListener('close', (event) => resolve(event.code)))
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('error', () => reject(new Error('socket refused')))
      ws.addEventListener('open', () => {
        if (mode === 'pending') {
          resolve()
          return
        }
        ws.send(hello(path, crypto.randomUUID()))
      })
      ws.addEventListener('message', (event) => {
        if (typeof event.data === 'string') return
        received.push(fromActor(new Uint8Array(event.data as ArrayBuffer)))
        resolve()
      })
    })
    if (mode !== 'pending') assert.equal(received[0]?.type, 'welcome')
    return { ws, close, received }
  }
  const post = async (
    path: string,
    token: string,
    base = '/sync/',
    cursor?: { actor: string; version: number; identity: string },
  ) => {
    const started = performance.now()
    const r = await fetch(origin + base + path, {
      method: 'POST',
      headers: {
        ...bearer(token),
        'content-type': exchangeType,
        // These values are never trusted by the Worker.
        'mofu-session': encodeURIComponent(JSON.stringify({ id: 'pretend', expiresAt: 1 })),
        'mofu-identity': 'alice',
        'mofu-installation': 'pretend',
      },
      body: frame(hello(path, 'watch', cursor)),
    })
    const messages = []
    if (r.status === 200) for await (const bytes of frames(r.body!)) messages.push(fromActor(bytes))
    else await r.arrayBuffer()
    return { status: r.status, messages, d1: Number(r.headers.get('x-d1-statements')), ms: performance.now() - started }
  }
  return { origin, id, user, room, group, db, first, login, issue, socket, post, call, testCall }
}

test('one sign-out closes that login on the user and workspace, including pending and notification sockets. Another login keeps syncing', async (t) => {
  const s = await start(t)
  const second = await s.login()
  const [a, b] = await Promise.all([s.issue(s.first), s.issue(second)])
  const revoked = await Promise.all([
    s.socket(s.user, a.token),
    s.socket(s.room, a.token),
    s.socket(s.user, a.token, 'pending'),
    s.socket(s.room, a.token, 'notify'),
  ])
  const kept = await Promise.all([s.socket(s.user, b.token), s.socket(s.room, b.token)])
  assert.deepEqual((await s.post('person/not-mine', a.token)).messages[0], { type: 'refused', reason: 'refused' })
  assert.equal((await s.post(s.user, s.first)).status, 401)
  assert.equal((await s.post(s.user, a.token.slice(0, -10) + 'invalid')).status, 401)
  assert.equal((await s.post(s.room, a.token)).messages[0]?.type, 'welcome')
  await s.testCall('fail?id=' + s.group)
  const signedOut = await s.call('/api/auth/sign-out', s.first, {})
  assert.equal(signedOut.status, 200)
  // The first close RPC failed. Admission must stop synchronously anyway.
  for (const target of [s.user, s.room]) assert.equal((await s.post(target, a.token)).status, 401)
  assert.equal((await s.call('/api/mofu/token', s.first)).status, 401)
  assert.equal((await fetch(s.origin + '/sync/' + s.room + '/attachments/test', { headers: bearer(a.token) })).status, 401)
  for (const r of revoked) {
    assert.equal(await r.close, 4003)
    assert.deepEqual(r.received.at(-1), { type: 'refused', reason: 'unauthenticated' })
  }
  assert.equal(await s.testCall('closes?id=' + s.group), 2)
  for (const r of kept) assert.equal(r.ws.readyState, WebSocket.OPEN)
  for (const target of [s.user, s.room]) assert.equal((await s.post(target, b.token)).messages[0]?.type, 'welcome')
})

test('profile delivery recovers from failure, lost acknowledgement and reverse order. Suspension and deletion revoke access', async (t) => {
  assert.equal(
    readFileSync(new URL('../../server/d1/0002_mofu_auth.sql', import.meta.url), 'utf8'),
    readFileSync(new URL('../../../../packages/better-auth/migration.sql', import.meta.url), 'utf8'),
  )
  const s = await start(t)
  const current = () => s.testCall('current?id=' + s.id)
  const update = async (name: string) => s.db.prepare('UPDATE "user" SET name=? WHERE id=?').bind(name, s.id).run()
  await s.testCall('drain')
  assert.deepEqual(await current(), { id: s.id, name: 'Ada', image: null, suspended: false })
  const a = await s.issue(s.first)
  await update('Grace')
  assert.deepEqual(await s.testCall('fail-profile'), { delivered: 0, retrying: 1, full: false })
  const stale = await s.db.prepare('SELECT revision FROM mofu_auth_events').first<number>('revision')
  assert.ok(stale)
  await update('Margaret')
  assert.deepEqual(await s.testCall('fail-profile?lost-ack'), { delivered: 0, retrying: 1, full: false })
  assert.equal(await s.testCall('replay?id=' + s.id + '&revision=' + stale), false)
  await s.db.prepare('UPDATE mofu_auth_events SET due=0').run()
  await Promise.all([s.testCall('drain'), s.testCall('drain')])
  assert.equal(await s.db.prepare('SELECT count(*) count FROM mofu_auth_events').first<number>('count'), 0)
  assert.deepEqual(await current(), { id: s.id, name: 'Margaret', image: null, suspended: false })
  const connected = await s.socket(s.room, a.token)
  // More than one normal drain can deliver. A suspension must not queue behind these.
  await s.db
    .prepare(
      "WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM ids WHERE n<80) INSERT INTO mofu_auth_events(user_id) SELECT 'other-'||n FROM ids",
    )
    .run()
  assert.deepEqual(await s.testCall('suspend?id=' + s.id), { delivered: 1, retrying: 0 })
  assert.equal(await connected.close, 4003)
  assert.equal((await s.post(s.user, a.token)).status, 401)
  assert.deepEqual(await current(), { id: s.id, name: 'Margaret', image: null, suspended: true })
  assert.equal((await s.call('/api/mofu/token', s.first)).status, 401)
  await s.db.prepare("DELETE FROM mofu_auth_events WHERE user_id LIKE 'other-%'").run()
  await s.testCall('suspend?enabled=true&id=' + s.id)
  assert.equal((await s.post(s.room, a.token)).status, 401)
  const b = await s.issue(await s.login())
  assert.equal((await s.post(s.user, b.token)).status, 200)
  await s.db.prepare('DELETE FROM "user" WHERE id=?').bind(s.id).run()
  await s.testCall('drain')
  assert.equal((await s.post(s.user, b.token)).status, 401)
  assert.equal(await current(), null)
  assert.equal(await s.testCall('replay?id=' + s.id + '&revision=' + stale), false)
  assert.equal(await current(), null)
})

test('a due profile retry keeps its place when a full batch of fresh events arrives', async (t) => {
  const s = await start(t)
  await s.testCall('drain')
  await s.db.prepare('UPDATE "user" SET name=? WHERE id=?').bind('Grace', s.id).run()
  assert.deepEqual(await s.testCall('fail-profile'), { delivered: 0, retrying: 1, full: false })
  // Move the retry into the past. A constant zero priority for new events
  // would let a steady stream of fresh logins starve this user forever.
  await s.db.prepare('UPDATE mofu_auth_events SET due=(unixepoch()-5)*1000 WHERE attempts=1').run()
  await s.db.prepare("INSERT INTO mofu_auth_events(user_id) VALUES('another-user')").run()
  assert.deepEqual(await s.testCall('drain?limit=1'), { delivered: 1, retrying: 0, full: true })
  assert.deepEqual(await s.testCall('current?id=' + s.id), { id: s.id, name: 'Grace', image: null, suspended: false })
  assert.equal(await s.db.prepare('SELECT user_id FROM mofu_auth_events').first('user_id'), 'another-user')
})

test('resuming before a failed suspension is delivered cannot revive its sessions or revoke new ones on replay', async (t) => {
  const s = await start(t)
  const a = await s.issue(s.first)
  const b = await s.issue(await s.login())
  const connected = await s.socket(s.room, b.token)
  // D1 committed the suspension, then delivery stopped. Even session
  // deletion events may still be queued when an administrator resumes.
  await s.db.prepare('INSERT INTO mofu_suspended(user_id) VALUES(?)').bind(s.id).run()
  await s.db
    .prepare('UPDATE mofu_auth_events SET due=?')
    .bind(Date.now() + 60_000)
    .run()
  assert.deepEqual(await s.testCall('suspend?enabled=true&id=' + s.id), { delivered: 1, retrying: 0 })
  assert.equal((await s.post(s.user, a.token)).status, 401)
  assert.equal((await s.post(s.room, b.token)).status, 401)
  assert.equal(await connected.close, 4003)
  const c = await s.issue(await s.login())
  await s.db.prepare('UPDATE mofu_auth_events SET due=0').run()
  await s.testCall('drain')
  assert.equal((await s.post(s.room, c.token)).status, 200)
})

test('a single shared renewable credential makes no D1 calls during multi-actor HTTPS polling', async (t) => {
  const s = await start(t)
  const validated = await s.post(s.user, s.first, '/test/validate/')
  assert.equal(validated.status, 200)
  assert.equal(validated.messages[0]?.type, 'welcome')
  const { token, d1 } = await s.issue(s.first, '/test/issue')
  assert.ok(d1 > 0)
  const cursors = new Map<string, { actor: string; version: number; identity: string }>()
  const times = [[] as number[], [] as number[]]
  const counts = [0, 0]
  const paths = [s.user, s.room]
  for (const path of paths) {
    const first = (await s.post(path, token)).messages[0]
    assert.ok(first?.type === 'welcome')
    cursors.set(path, first)
  }
  for (let i = 0; i < 40; i++) {
    const path = paths[i % 2]!
    for (const mode of i % 2 ? [1, 0] : [0, 1]) {
      const r = await s.post(path, mode ? token : s.first, mode ? '/test/signed/' : '/test/session/', cursors.get(path))
      assert.equal(r.status, 200)
      assert.equal(r.messages[0]?.type, 'welcome')
      assert.equal(r.messages[0].fullResync, false)
      counts[mode] = counts[mode]! + r.d1
      times[mode]!.push(r.ms)
    }
  }
  const stats = times.map((values, i) => {
    values.sort((a, b) => a - b)
    return { D1: counts[i], p50: values[19]!.toFixed(2), p95: values[37]!.toFixed(2) }
  })
  t.diagnostic(
    JSON.stringify({
      environment: 'Miniflare, milliseconds, 40 HTTPS-protocol polls over loopback HTTP',
      schemaCheckAndSessionD1: validated.d1,
      issueD1: d1,
      session: stats[0],
      signed: stats[1],
    }),
  )
  assert.ok(counts[0]! >= 40)
  assert.equal(counts[1], 0)
})

test('same-origin issuance, automatic expiry, token refresh and account binding', async (t) => {
  const s = await start(t)
  const endpoint = s.origin + '/test/issue?ttl=3'
  assert.equal(
    (await fetch(endpoint, { method: 'POST', headers: { ...bearer(s.first), origin: 'https://another.example' } })).status,
    403,
  )
  let calls = 0
  const token = syncToken({
    identity: s.id,
    endpoint,
    session: async () => {
      calls++
      return s.first
    },
  })
  const [value, same] = await Promise.all([token(), token()])
  assert.ok(value)
  assert.equal(value, same)
  assert.equal(calls, 1)
  const ws = await s.socket(s.room, value)
  assert.equal(await ws.close, 4001)
  assert.equal((await s.post(s.room, value)).status, 401)
  const renewed = await token()
  assert.ok(renewed && renewed !== value)
  assert.equal(calls, 2)
  assert.equal((await s.post(s.room, renewed)).status, 200)
  assert.equal(await syncToken({ identity: 'other', endpoint, session: async () => s.first })(), null)
  token.invalidate()
  await token()
  assert.equal(calls, 3)
})

test('only the verified Better Auth installation can spend its allocation, including after token renewal', async (t) => {
  const s = await start(t)
  // Provision through a trusted back channel. The verified device registry is
  // not writable by clients. Neither an account nor a session secret is a device id.
  await s.db.prepare('CREATE TABLE verified_devices(owner TEXT, sid TEXT PRIMARY KEY, installation TEXT)').run()
  await s.db.prepare("INSERT INTO verified_devices SELECT userId, id, 'phone' FROM session WHERE userId=?").bind(s.id).run()
  await s.testCall('stock?id=' + s.id)
  const other = await s.login()
  const phone = await s.issue(s.first, '/test/installation')
  const guest = await s.issue(other, '/test/installation')
  assert.equal(phone.d1, guest.d1)
  assert.equal(phone.d1, 2)
  const options = { signal: AbortSignal.timeout(10_000) }
  async function device(token: string) {
    const database = sqlite()
    const db = await openFieldbook({
      database,
      identity: s.id,
      server: s.origin + '/test/sync',
      token: async () => token,
      pollInterval: false,
    })
    const home = db.space(s.id)
    t.after(async () => {
      db.close()
      await database.close()
    })
    const coffee = home.from(stock).where({ id: 'coffee' })
    const quantity = async () => (await coffee.first())!.quantity
    const sync = () => home.sync(options)
    await sync()
    return {
      quantity,
      sync,
      spend: async (receipt: string) => {
        await coffee.update({ quantity: (await quantity()).spend('phone', 1, receipt) })
        await sync()
        return (await quantity()).remaining
      },
    }
  }
  const visitor = await device(guest.token)
  assert.equal(await visitor.spend('unauthorized'), 4)
  assert.equal(await (await device(phone.token)).spend('sale1'), 3)
  const renewed = await s.issue(s.first, '/test/installation')
  assert.equal(await (await device(renewed.token)).spend('sale2'), 2)
  const receipt = await s.post('space/' + s.id, renewed.token, '/test/sync/')
  assert.equal(receipt.d1, 0)
  assert.equal(receipt.status, 200)
  assert.equal((await s.call('/api/auth/sign-out', s.first, {})).status, 200)
  assert.equal((await s.post('space/' + s.id, renewed.token, '/test/sync/')).status, 401)
  await visitor.sync()
  assert.equal((await visitor.quantity()).remaining, 2)
})
