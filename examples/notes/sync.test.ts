import assert from 'node:assert/strict'
import { test } from 'node:test'
import { add } from '@mofu-sync/orm'
import { testLink } from '@mofu-sync/testing'
import { testWorker } from '@mofu-sync/testing/worker'
import { notes, open } from './generated/mofu.ts'

test('replay a counter edit while a second device is waiting', { timeout: 15_000 }, async () => {
  await using worker = await testWorker(new URL('./generated/server.ts', import.meta.url))
  await using link = await testLink(worker.server)
  await using tabletLink = await testLink(worker.server)
  await using phone = await open({ ...worker.device(), server: link.url })
  await using tablet = await open({ ...worker.device(), server: tabletLink.url })
  const home = phone.notebook('home')
  const other = tablet.notebook('home')
  const pass = { signal: AbortSignal.timeout(10_000) }
  await home.insert(notes, { id: 'shared', title: 'Coffee' })
  await home.sync(pass)
  await other.sync(pass)

  const gate = link.pauseNext('push')
  try {
    await home.byKey(notes, 'shared').update({ views: add(2) })
    assert.equal((await gate.entered)?.kind, 'push')
    tabletLink.next('push', 'duplicate')
    await other.byKey(notes, 'shared').update({ views: add(3) })
    await other.sync(pass)
    assert.equal((await other.find(notes, 'shared'))?.views, 3)
  } finally {
    gate.release()
  }
  await home.sync(pass)
  await other.sync(pass)
  assert.equal((await home.find(notes, 'shared'))?.views, 5)
  assert.equal((await other.find(notes, 'shared'))?.views, 5)
  assert.equal(tabletLink.events.find(e => e.action === 'duplicate')?.deliveries, 2)
  assert.equal(link.upgrades + tabletLink.upgrades, 0)
})
