import assert from 'node:assert/strict'
import { test } from 'node:test'
import { open, notes } from '../../../examples/notes/generated/mofu.ts'
import * as inbox from '../../../examples/inbox/generated/client.ts'
import { ColorCode } from '../../../examples/fieldbook/color/index.ts'
import * as book from '../../../examples/fieldbook/generated/mofu.ts'
import { OrderedList } from '../../ordered-list/src/index.ts'
import { RichText } from '../../rich-text/src/index.ts'
import { GeoPoint } from '../../spatial/src/index.ts'
import { testLink } from '../src/index.ts'
import { testWorker } from '../src/worker.ts'

const project = new URL('../../../examples/notes/generated/server.ts', import.meta.url)
const signal = () => AbortSignal.timeout(8_000)

test('a generated worker authenticates requests and shares edits across two private SQLite files', async () => {
  await using worker = await testWorker(project)
  assert.match(worker.server, /^http:\/\/127\.0\.0\.1:\d+\/sync$/)
  const response = await fetch(worker.server + '/notebook/room', { method: 'POST' })
  assert.equal(response.status, 401)
  await using link = await testLink(worker.server)
  await using phone = await open({ ...worker.device(), server: link.url })
  await using tablet = await open(worker.device())
  const home = phone.notebook('東京 / work')
  const other = tablet.notebook('東京 / work')
  link.next('push', 'lose')
  await home.insert(notes, { id: 'a', title: 'Tea', draft: 'private', views: 1 })
  await home.sync({ signal: signal() })
  await other.sync({ signal: signal() })
  const copy = await other.find(notes, 'a')
  assert.equal(copy?.views, 1)
  assert.equal(copy?.draft, null)
  await other.byKey(notes, 'a').update({ title: 'Coffee' })
  await other.sync({ signal: signal() })
  await home.sync({ signal: signal() })
  assert.equal((await home.find(notes, 'a'))?.title, 'Coffee')
  assert.equal((await home.find(notes, 'a'))?.draft, 'private')
})

test('each worker has isolated storage and credentials, even for the same generated module', async () => {
  await using one = await testWorker(project)
  await using two = await testWorker(project)
  await using a = await open(one.device())
  await using b = await open(two.device())
  await a.notebook('one').insert(notes, { id: '1', title: 'Tea' })
  await a.notebook('one').sync({ signal: signal() })
  await b.notebook('one').sync({ signal: signal() })
  assert.equal(await b.from(notes).count(), 0)
  await using wrong = await open({ ...two.device(), token: one.device().token })
  await assert.rejects(wrong.notebook('one').sync({ signal: signal() }), { reason: 'unauthenticated' })
  await one.close()
  await one.close()
  assert.throws(() => one.device(), /closed/)
})

test('one generated namespace per actor, including WebSocket clients', async () => {
  await using worker = await testWorker(new URL('../../../examples/inbox/generated/server.ts', import.meta.url))
  await using a = await inbox.open(worker.device())
  await using b = await inbox.open({ ...worker.device(), realtime: true })
  await a.user('same').insert(inbox.profiles, { id: '1', name: 'One', suspended: false })
  await a.group('same').insert(inbox.members, { member: '1' })
  await a.user('same').sync({ signal: signal() })
  await a.group('same').sync({ signal: signal() })
  await b.group('same').sync({ signal: signal() })
  assert.equal(await b.from(inbox.members).count(), 1)
  assert.equal(await b.from(inbox.profiles).count(), 0)
  await b.user('same').sync({ signal: signal() })
  assert.equal(await b.from(inbox.profiles).count(), 1)
})

test('the generated worker bundles the selected extensions and application codecs', async () => {
  await using worker = await testWorker(new URL('../../../examples/fieldbook/generated/server.ts', import.meta.url))
  await using a = await book.open(worker.device())
  await using b = await book.open(worker.device())
  await a.space('notes').insert(book.pages, {
    id: '1',
    title: 'Planning',
    body: new RichText().insert(0, 'Coffee ☕'),
    checklist: new OrderedList().append('beans'),
    location: new GeoPoint(12, -30),
    accent: new ColorCode('#1A2B3C'),
  })
  await a.space('notes').sync({ signal: signal() })
  await b.space('notes').sync({ signal: signal() })
  const page = await b.space('notes').find(book.pages, '1')
  assert.equal(page?.accent?.hex, '#1A2B3C')
  assert.equal(page?.body.text, 'Coffee ☕')
  assert.deepEqual(page?.location, new GeoPoint(12, -30))
  assert.deepEqual(page?.checklist.values, ['beans'])
})

test('setup errors point back to the generated server entry before starting a listener', async () => {
  await assert.rejects(testWorker(new URL('./missing.ts', import.meta.url)), /generate\.server/)
  await assert.rejects(testWorker(new URL('../../../examples/notes/generated/mofu.ts', import.meta.url)), /No generated actors/)
})
