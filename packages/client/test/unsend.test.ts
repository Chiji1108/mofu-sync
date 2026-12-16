import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { until } from '../../durable-objects/test/host.ts'
import { App, host, stopAll } from './app.ts'

// A row made and deleted on a device before the server has either. Who is shown it depends on whether both are in one batch.

after(stopAll)
/** Alice, and Bob, whose database notes every row that is ever in his table. */
const two = async () => {
  const h = await host()
  const [a, b] = [await new App(h, 'alice').open(), await new App(h, 'bob').open()]
  b.db.exec(`create table seen (id text not null); create trigger saw after insert on tasks begin insert into seen values (new.id); end`)
  for (const x of [a, b]) await x.one.connect(), await x.synced()
  return { a, b, saw: (id: string) => b.db.prepare('select 1 from seen where id = ?').get(id) !== undefined }
}
/** All that alice wrote has reached Bob, who then has only these. */
const settled = async (a: App, b: App, ids: string[]) => {
  a.make('last')
  await until('bob has the last', () => b.rows.some((r) => r.id === 'last'))
  assert.deepEqual(b.rows.map((r) => r.id), ['last', ...ids])
}

test('made and deleted in one batch, a row is shown to nobody else', async () => {
  const { a, b, saw } = await two()
  await a.one.disconnect()
  a.make('words')
  a.write("delete from tasks where id = 'words'")
  await a.one.connect()
  await settled(a, b, [])
  assert.equal(saw('words'), false)
})

test('where more than a batch was written in between, others are shown the row until the batch with its delete arrives', async () => {
  const { a, b, saw } = await two()
  await a.one.disconnect()
  a.make('words')
  a.make('long', 'x'.repeat(1_100_000))
  a.write("delete from tasks where id = 'words'")
  await a.one.connect()
  await settled(a, b, ['long'])
  assert.equal(saw('words'), true)
})

test('where a batch was made up before the delete and did not arrive, it is sent as it was, and others are shown the row', async () => {
  const { a, b, saw } = await two()
  a.lost = true
  a.make('words')
  await until('it is on its way', () => a.db.prepare('select sent from mofu_actors').get()!.sent !== null)
  assert.equal(saw('words'), false)
  await a.one.disconnect()
  a.write("delete from tasks where id = 'words'")
  a.lost = false
  await a.one.connect()
  await settled(a, b, [])
  assert.equal(saw('words'), true)
})
