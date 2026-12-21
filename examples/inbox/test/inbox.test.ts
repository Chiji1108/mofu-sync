import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { sqlite } from '@mofu-sync/orm/node'
import { Host } from '../../../packages/durable-objects/test/host.ts'
import { group, inbox, messages, open, summaries, user, type InboxRow } from '../generated/client.ts'
import { watchInbox } from '../client.ts'

test('a user actor merges private group summaries. Edits, read markers, hidden rows, withdrawals and rejoining converge', async (t) => {
  const root = mkdtempSync(tmpdir() + '/mofu-inbox-')
  const worker = await new Host(root, {
    entry: new URL('fixture.ts', import.meta.url).pathname,
    actors: { GROUPS: 'Group', USERS: 'User' },
  }).start()
  const devices: (() => Promise<void>)[] = []
  const browser = new EventTarget()
  Object.assign(globalThis, {
    addEventListener: browser.addEventListener.bind(browser),
    removeEventListener: browser.removeEventListener.bind(browser),
  })
  t.after(async () => {
    for (const close of devices) await close()
    await worker.stop()
    rmSync(root, { recursive: true, force: true })
  })
  const send = async (action: string, group: string, member?: string, id?: string, author?: string) => {
    const response = await fetch('http://' + worker.at + '/' + action, {
      method: 'POST',
      body: JSON.stringify({ group, member, id, author }),
    })
    assert.ok(response.ok, await response.clone().text())
    return response.json()
  }
  for (const g of ['cats', 'dogs']) for (const m of ['alex', 'bob']) await send('join', g, m)
  const device = async (identity: string) => {
    const database = sqlite()
    const db = await open({
      database,
      identity,
      token: async () => identity,
      server: 'http://' + worker.at + '/sync',
      pollInterval: false,
    })
    devices.push(async () => {
      db.close()
      await database.close()
    })
    const room = (id: string) => db.actor(group, id)
    const post = async (g: string, id: string, body: string) => {
      await db.insert(messages, { group: g, id, body, author: identity })
      await room(g).sync()
    }
    const account = db.actor(user, identity)
    const expect = async (expected: [string, string, number][]) => {
      let observed: unknown
      for (const until = Date.now() + 5000; Date.now() < until; await delay(10)) {
        await account.sync()
        const items = await db.from(inbox).orderBy(inbox.c.groupId.asc()).all()
        observed = items.map((row) => [row.groupId, row.preview, row.unread])
        if (JSON.stringify(observed) === JSON.stringify(expected)) return
      }
      assert.deepEqual(observed, expected, identity)
    }
    return { db, room, post, expect }
  }
  const alex = await device('alex')
  const bob = await device('bob')
  const phone = await device('bob')
  const renders: InboxRow[][] = []
  const stop = watchInbox(phone.db, 'bob', (rows) => renders.push(rows))
  devices.unshift(async () => stop())

  await alex.post('cats', 'one', ' Hello ')
  await alex.post('dogs', 'one', 'Dog')
  await alex.post('cats', 'two', 'Again')
  await bob.expect([
    ['cats', 'Again', 2],
    ['dogs', 'Dog', 1],
  ])
  await alex.expect([
    ['cats', 'Again', 0],
    ['dogs', 'Dog', 0],
  ])
  await phone.expect([
    ['cats', 'Again', 2],
    ['dogs', 'Dog', 1],
  ])
  assert.equal(await phone.db.from(messages).count(), 0)
  assert.equal(await phone.db.from(summaries).count(), 0)
  await send('hidden', 'cats', 'bob', 'three', 'alex')
  await alex.expect([
    ['cats', 'private', 0],
    ['dogs', 'Dog', 0],
  ])
  assert.equal(await send('read', 'cats', 'bob', 'three'), false)
  assert.equal(await send('read', 'cats', 'bob', 'one'), true)
  await bob.expect([
    ['cats', 'Again', 1],
    ['dogs', 'Dog', 1],
  ])
  await bob.room('cats').sync()
  const local = await bob.db.from(summaries).all()
  assert.deepEqual(
    local.map((row) => [row.member, row.preview, row.unread]),
    [['bob', 'Again', 1]],
  )
  await bob.post('cats', 'four', 'From Bob')
  await alex.expect([
    ['cats', 'From Bob', 1],
    ['dogs', 'Dog', 0],
  ])
  await bob.expect([
    ['cats', 'From Bob', 1],
    ['dogs', 'Dog', 1],
  ])
  await bob.room('cats').partition(messages).loadNewest()
  const last = bob.db.from(messages).where({ group: 'cats', id: 'four' })
  assert.equal((await last.first())?.body, 'From Bob')
  await last.update({ body: 'Edited' })
  await bob.room('cats').sync()
  assert.equal((await last.first())?.body, 'Edited')
  await alex.expect([
    ['cats', 'Edited', 1],
    ['dogs', 'Dog', 0],
  ])
  assert.equal(await send('read', 'cats', 'bob', 'four'), true)
  assert.equal(await send('read', 'cats', 'bob', 'one'), true)
  await bob.expect([
    ['cats', 'Edited', 0],
    ['dogs', 'Dog', 1],
  ])
  await last.delete()
  await bob.room('cats').sync()
  await alex.expect([
    ['cats', 'private', 0],
    ['dogs', 'Dog', 0],
  ])
  await bob.expect([
    ['cats', 'Again', 0],
    ['dogs', 'Dog', 1],
  ])
  assert.deepEqual(await send('audit', 'cats'), { count: 2, differences: [] })
  assert.equal(await send('rebuild', 'cats'), 2)
  await send('leave', 'cats', 'bob')
  await phone.expect([['dogs', 'Dog', 1]])
  await alex.post('cats', 'five', 'Before rejoining')
  assert.equal(await send('read', 'cats', 'bob', 'five'), false)
  await send('join', 'cats', 'bob')
  await phone.expect([
    ['cats', 'Before rejoining', 0],
    ['dogs', 'Dog', 1],
  ])
  await alex.post('cats', 'six', 'New')
  await phone.expect([
    ['cats', 'New', 1],
    ['dogs', 'Dog', 1],
  ])
  assert.deepEqual(await send('audit', 'cats'), { count: 2, differences: [] })
  assert.ok(renders.some((rows) => rows.length === 2))
  assert.ok(!renders.flat().some((row) => row.preview === 'private'))
})
