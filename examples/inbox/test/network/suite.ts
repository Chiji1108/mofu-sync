import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { exchangeType, frame, frames } from '@mofu-sync/definition/exchange'
import { encoder, fromActor } from '@mofu-sync/definition/wire'
import { sqlite } from '@mofu-sync/orm/node'
import { group, inbox, messages, open, profiles, user } from '../../generated/client.ts'

const wire = encoder({ tables: [] })
type Login = { identity: string; session: string; token: string; d1: number }
type Position = { actor: string; version: number; identity: string }

/** Run the same test against a disposable Miniflare or deployed Worker. */
export async function measure(origin: string, probe: string, samples = 40) {
  const signal = AbortSignal.timeout(120_000)
  const sockets: WebSocket[] = []
  const cleanup: (() => Promise<void>)[] = []
  const secret = crypto.randomUUID()
  const call = async (path: string, credential?: string, body?: object | Uint8Array<ArrayBuffer>) => {
    const framed = body instanceof Uint8Array
    return fetch(origin + path, {
      signal,
      method: 'POST',
      redirect: 'error',
      headers: {
        origin,
        'x-mofu-probe': probe,
        ...(credential && { authorization: 'Bearer ' + credential }),
        'content-type': framed ? exchangeType : 'application/json',
      },
      body: framed ? body : JSON.stringify(body ?? {}),
    })
  }
  const account = async (name: string, again = false): Promise<Login> => {
    const path = again ? '/api/auth/sign-in/email' : '/api/auth/sign-up/email'
    const response = await call(path, undefined, { name, email: name.toLowerCase() + '@example.test', password: secret })
    assert.equal(response.status, 200, path + ' failed')
    const session = response.headers.get('set-auth-token')
    assert.ok(session, 'Expected a Better Auth bearer credential')
    const {
      user: { id: identity },
    } = (await response.json()) as { user: { id: string } }
    const result = await call('/api/mofu/token', session)
    assert.equal(result.status, 200, 'token issuance failed')
    const issued = (await result.json()) as { token: string; identity: string }
    assert.equal(issued.identity, identity)
    return { identity, session, token: issued.token, d1: Number(result.headers.get('x-d1-statements')) }
  }
  const device = async (login: Login) => {
    const database = sqlite()
    const db = await open({
      database,
      server: origin + '/sync',
      identity: login.identity,
      token: async () => login.token,
      pollInterval: false,
    })
    cleanup.push(async () => {
      db.close()
      await database.close()
    })
    return db
  }
  function hello(path: string, identity: string, cursor?: Position, client: string = crypto.randomUUID()) {
    return wire.fromDevice({
      type: 'hello',
      contract: (path.startsWith('group/') ? group : user).digest,
      account: identity,
      client,
      actor: cursor?.actor ?? null,
      cursor: cursor?.version ?? null,
      syncedIdentity: cursor?.identity ?? null,
    })
  }
  async function socket(path: string, who: Login) {
    const ws = new WebSocket(origin.replace(/^http/, 'ws') + '/sync/' + path, [
      'mofu',
      'mofu.token.' + Buffer.from(who.token).toString('base64url'),
    ])
    sockets.push(ws)
    ws.binaryType = 'arraybuffer'
    const closed = new Promise<number>((resolve) => ws.addEventListener('close', (e) => resolve(e.code)))
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => ws.send(hello(path, who.identity)))
      ws.addEventListener('error', () => reject(new Error('socket failed')))
      ws.addEventListener('close', () => reject(new Error('socket closed before welcome')))
      ws.addEventListener(
        'message',
        (event) => {
          if (fromActor(new Uint8Array(event.data as ArrayBuffer)).type === 'welcome') resolve()
          else reject(new Error('missing socket welcome'))
        },
        { once: true },
      )
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
    return { ws, closed }
  }

  async function poll(path: string, login: Login, fresh: boolean, cursor?: Position) {
    const data = frame(hello(path, login.identity, cursor, 'bench'))
    const start = performance.now()
    const response = await call((fresh ? '/fresh/' : '/sync/') + path, fresh ? login.session : login.token, data)
    assert.equal(response.status, 200)
    let position: Position | undefined
    for await (const bytes of frames(response.body!)) {
      const message = fromActor(bytes)
      if (message.type === 'welcome') {
        if (cursor) assert.equal(message.fullResync, false)
        position = message
      }
      if (message.type === 'refused') assert.fail('unexpected refusal')
    }
    const ms = performance.now() - start
    assert.ok(position)
    assert.ok(response.headers.has('x-d1-statements'))
    return { ms, position, d1: Number(response.headers.get('x-d1-statements')) }
  }

  try {
    const hidden = await fetch(origin + '/ready', { signal, redirect: 'error' })
    assert.equal(hidden.status, 404)
    const a = await account('Ada')
    const spare = await account('Ada', true)
    const b = await account('Ben')
    assert.equal(a.identity, spare.identity)
    const personal = 'user/' + a.identity
    const room = 'group/coffee'
    const unauthorized = await call('/sync/' + personal, b.token, frame(hello(personal, b.identity)))
    assert.equal(unauthorized.status, 200)
    const answers = []
    for await (const chunk of frames(unauthorized.body!)) answers.push(fromActor(chunk).type)
    assert.deepEqual(answers, ['refused'])
    for (const login of [a, b]) assert.equal((await call('/enroll', login.session)).status, 204)
    const phone = await device(a)
    const tablet = await device(b)
    const mine = phone.user(a.identity)
    const chat = tablet.group('coffee')
    const until = async (check: () => Promise<boolean>) => {
      for (let i = 0; i < 50; i++) {
        await mine.sync({ signal })
        if (await check()) return
        await delay(150, undefined, { signal })
      }
      assert.fail('Inbox delivery timed out')
    }
    const get = () => mine.from(inbox).where({ groupId: 'coffee' }).first()
    await chat.insert(messages, { id: 'one', author: b.identity, body: 'First message' })
    await chat.sync({ signal })
    await until(async () => (await get())?.unread === 1)
    assert.equal((await get())?.preview, 'First message')
    assert.equal((await call('/sync/group/%00', a.token)).status, 400)
    assert.equal((await call('/sync/unknown/coffee', a.token)).status, 404)
    assert.equal((await call('/groups/%00/read', a.token, { message: 'one' })).status, 400)
    assert.equal((await call('/groups/coffee/read', undefined, { message: 'one' })).status, 401)
    assert.equal((await call('/groups/coffee/read', a.token, new Uint8Array([123]))).status, 400)
    assert.equal((await call('/groups/coffee/read', a.token, { message: 'missing' })).status, 404)
    assert.equal((await get())?.unread, 1)
    assert.equal((await call('/groups/coffee/read', a.token, { message: 'one' })).status, 204)
    await until(async () => (await get())?.unread === 0)
    assert.equal((await call('/api/auth/update-user', a.session, { name: 'Ada Lovelace' })).status, 200)
    assert.equal((await call('/drain')).status, 200)
    await until(async () => (await mine.from(profiles).first())?.name === 'Ada Lovelace')

    const targets = [personal, room]
    const positions = new Map<string, Position>()
    for (const path of targets) {
      await poll(path, a, true)
      positions.set(path, (await poll(path, a, false)).position)
    }
    const modes = [
      { d1: 0, times: [] as number[] },
      { d1: 0, times: [] as number[] },
    ]
    for (let i = 0; i < samples; i++) {
      const path = targets[i % 2]!
      // Balance first/second position within each actor, including network reuse.
      for (const k of i % 4 < 2 ? [0, 1] : [1, 0]) {
        const r = await poll(path, a, k === 0, positions.get(path))
        modes[k]!.d1 += r.d1
        modes[k]!.times.push(r.ms)
      }
    }
    const timings = modes.map(({ d1, times }) => {
      times.sort((x, y) => x - y)
      const percentile = (fraction: number) => Number(times[Math.ceil(times.length * fraction) - 1]!.toFixed(2))
      return { d1, p50: percentile(0.5), p95: percentile(0.95) }
    })
    assert.ok(timings[0]!.d1 >= samples)
    assert.equal(timings[1]!.d1, 0)
    assert.equal(a.d1, 1)

    // Only this last section uses WebSockets. The delivery above must
    // succeed on HTTP alone. End two sockets while the other login survives.
    const one = await socket(personal, a)
    const two = await socket(room, a)
    const other = await socket(room, spare)
    assert.equal((await call('/api/auth/sign-out', a.session)).status, 200)
    const timeout = AbortSignal.timeout(20_000)
    const closes = Promise.all([one.closed, two.closed])
    const missed = new Promise<never>((_, reject) =>
      timeout.addEventListener('abort', () => reject(timeout.reason), { once: true }),
    )
    assert.deepEqual(await Promise.race([closes, missed]), [4003, 4003])
    assert.equal(other.ws.readyState, 1)
    assert.equal((await call('/groups/coffee/read', a.token, { message: 'one' })).status, 401)
    assert.equal((await call('/groups/coffee/read', spare.token, { message: 'one' })).status, 204)
    for (const path of targets) {
      const response = await call('/sync/' + path, a.token, frame(hello(path, a.identity)))
      assert.equal(response.status, 401)
      await poll(path, spare, false)
    }
    return { samplesPerMode: samples, issueD1: a.d1, session: timings[0], signed: timings[1] }
  } finally {
    for (const ws of sockets) ws.close()
    await Promise.all(cleanup.map((close) => close()))
  }
}
