import assert from 'node:assert/strict'
import { test } from 'node:test'
import { testWorker } from '@mofu-sync/testing/worker'
import { open, todos } from './generated/mofu.ts'

test('share a task and keep a private one', async () => {
  await using worker = await testWorker()
  await using phone = await open(worker.device())
  await using laptop = await open(worker.device())
  const home = phone.list('home')
  const copy = laptop.list('home')
  const pass = { signal: AbortSignal.timeout(10_000) }

  await phone.insert(todos, { id: 'private', title: 'Journal', createdAt: 1 })
  await home.insert(todos, { id: 'a', title: 'Buy tea', createdAt: 2 })
  await home.sync(pass)
  await copy.sync(pass)
  assert.equal((await copy.find(todos, 'a'))?.title, 'Buy tea')
  assert.equal(await laptop.find(todos, 'private'), undefined)

  await copy.byKey(todos, 'a').update({ done: true })
  await copy.sync(pass)
  await home.sync(pass)
  assert.equal((await home.find(todos, 'a'))?.done, true)
})
