import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { add } from '@mofu-sync/orm'
import { sqlite } from '@mofu-sync/orm/node'
import { notes, open } from '../../../examples/notes/generated/mofu.ts'
import { notes as testWorker } from '../../../native/test/host.ts'
import { testLink } from '../src/index.ts'

test('two devices converge after offline edits, inverted delivery, replay and a lost acknowledgement', async (t) => {
  const host = await testWorker()
  t.after(() => host.close())
  const device = async () => {
    const link = await testLink(host.server)
    const database = sqlite()
    const db = await open({ database, identity: 'demo', server: link.url, token: async () => 'local-test', pollInterval: false })
    t.after(async () => {
      db.close()
      await link.stop()
      await database.close()
    })
    return { link, actor: db.notebook('home'), db }
  }
  const phone = await device()
  const tablet = await device()
  const options = { signal: AbortSignal.timeout(15_000) }
  const key = notes.c.id.eq('shared')
  await phone.actor.insert(notes, { id: 'shared', title: 'Coffee' })
  await phone.actor.sync(options)
  await tablet.actor.sync(options)
  phone.link.offline = true
  const first = phone.link.pauseNext('push')
  await phone.actor
    .from(notes)
    .where(key)
    .update({ views: add(2) })
  const request = new AbortController()
  const cancelled = assert.rejects(phone.actor.sync({ signal: request.signal }), { name: 'AbortError' })
  while (!phone.link.events.some((e) => e.action === 'offline')) await delay(10, undefined, options)
  request.abort()
  await cancelled
  assert.equal((await phone.db.delivery().get()).needsSync, true)
  assert.ok(phone.link.events.some((event) => event.action === 'offline' && event.deliveries === 0))

  phone.link.offline = false
  const pending = phone.actor.sync(options)
  try {
    assert.equal((await first.entered)?.kind, 'push')
    tablet.link.next('push', 'duplicate')
    await tablet.actor
      .from(notes)
      .where(key)
      .update({ views: add(3) })
    await tablet.actor.sync(options)
    assert.equal(tablet.link.events.find((event) => event.action === 'duplicate')?.deliveries, 2)
    assert.equal((await tablet.actor.from(notes).first())?.views, 3)
  } finally {
    first.release()
    await pending
  }
  for (const action of ['lose', 'disconnect'] as const) {
    phone.link.next('push', action)
    await phone.actor
      .from(notes)
      .where(key)
      .update({ views: add(1) })
    await phone.actor.sync(options)
    assert.equal(phone.link.events.find((event) => event.action === action)?.status, 200)
  }
  await tablet.actor.sync(options)
  for (const { link, actor, db } of [phone, tablet]) {
    assert.equal((await actor.from(notes).first())?.views, 7)
    assert.equal((await db.delivery().get()).needsSync, false)
    assert.equal(link.upgrades, 0)
    assert.ok(link.events.every((event) => !JSON.stringify(event).includes('local-test')))
  }
})

test('links stay local, one-shot failures skip the Worker, shutdown releases pending requests', async () => {
  for (const url of ['https://example.com', 'http://x@localhost', 'http://localhost/?k=secret', 'http://localhost.example']) {
    await assert.rejects(testLink(url), /local/)
  }
  const link = await testLink('http://127.0.0.1')
  try {
    link.next('other', 'fail')
    assert.equal((await fetch(link.url + '/test?token=secret')).status, 503)
    assert.deepEqual(link.events, [{ kind: 'other', pathname: '/test', action: 'fail', deliveries: 0 }])
    link.clear()
    const cancel = link.pauseNext('other')
    cancel.release()
    assert.equal(await cancel.entered, undefined)
    const waiting = link.pauseNext('ask')
    const paused = link.pauseNext('other')
    const failed = assert.rejects(fetch(link.url))
    assert.equal((await paused.entered)?.kind, 'other')
    await link.stop()
    await failed
    assert.equal(await waiting.entered, undefined)
  } finally {
    await link.stop()
  }
})
