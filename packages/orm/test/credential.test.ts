import assert from 'node:assert/strict'
import { test } from 'node:test'
import { syncToken } from '@mofu-sync/orm'

const options = { identity: 'lin', endpoint: 'https://app.example/token' }
const issued = { identity: 'lin', token: 'once', expiresAt: 31000, serverTime: 1000 }

test('a delayed login cannot send credentials after the account was closed', async () => {
  const pending = Promise.withResolvers<string>()
  const token = syncToken({ ...options, session: () => pending.promise, fetch: async () => assert.fail('signed out') })
  const read = token()
  const other = token()
  await Promise.resolve()
  token.invalidate()
  assert.equal(await read, null)
  assert.equal(await other, null)
  pending.resolve('prior-login')
})

test('a late response from a cancelled issuer cannot overwrite a new session', async () => {
  const started = Promise.withResolvers<AbortSignal>()
  const response = Promise.withResolvers<Response>()
  let attempts = 0
  const token = syncToken({
    ...options,
    fetch: async (_, init) => {
      if (++attempts !== 1) return Response.json(issued)
      started.resolve(init!.signal!)
      return response.promise
    },
  })
  const wait = token()
  const signal = await started.promise
  token.invalidate()
  assert.equal(signal.aborted, true)
  assert.equal(await wait, null)
  assert.equal(await token(), issued.token)
  response.resolve(Response.json({ ...issued, token: 'old' }))
  await new Promise((done) => setImmediate(done))
  assert.equal(await token(), issued.token)
  assert.equal(attempts, 2)
})

test('the token response is bounded on the wire and rejected results are not cached', async () => {
  let attempts = 0
  let cancelled = false
  const token = syncToken({
    ...options,
    fetch: async (_, init) => {
      assert.equal(init?.redirect, 'error')
      attempts++
      if (attempts === 1)
        return new Response(
          new ReadableStream({
            pull: (target) => target.enqueue(new Uint8Array(512)),
            cancel() {
              cancelled = true
            },
          }),
        )
      if (attempts === 2) return Response.json({ ...issued, token: 'broken token' })
      if (attempts === 3) return Response.json({ ...issued, identity: 'other' })
      return Response.json(issued)
    },
  })
  await assert.rejects(token(), /16 KiB/)
  assert.equal(cancelled, true)
  await assert.rejects(token(), /Invalid sync credential/)
  assert.equal(await token(), null)
  assert.equal(await token(), issued.token)
  assert.equal(await token(), issued.token)
  assert.equal(attempts, 4)
})
