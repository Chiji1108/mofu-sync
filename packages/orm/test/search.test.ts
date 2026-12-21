import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { notes as testServer } from '../../../native/test/host.ts'
import { comments, notes, open } from '../../../examples/notes/generated/mofu.ts'

test('literal trigram and short searches stay scoped through writes, raw SQL and rollback', async () => {
  await using db = await open(':memory:')
  const home = db.notebook('home')
  await home.insert(notes, { id: 'one', title: '東京駅前', draft: '🦊A' })
  await db.notebook('work').insert(notes, { id: 'two', title: '東京駅' })
  for (const term of ['東', '東京', '東京駅', '🦊a']) {
    const matches = await home.from(notes).where(notes.search(term)).all()
    assert.deepEqual(matches.map(m => m.id), ['one'])
  }
  for (const term of ['', '東京駅" OR "', '\0', '%', '_']) {
    assert.equal(await home.from(notes).where(notes.search(term)).count(), 0)
  }
  const query = home.from(notes).where(notes.search('東京駅'))
  await assert.rejects(home.atomic(async tx => {
    await tx.from(notes).where({ id: 'one' }).update({ title: 'Coffee' })
    assert.equal(await tx.from(notes).where(notes.search('東京駅')).count(), 0)
    throw Error('rollback')
  }), /rollback/)
  assert.equal(await query.count(), 1)
  await db.sql("UPDATE notes SET title = 'a \"quote\"' WHERE id='one'")
  assert.equal(await query.count(), 0)
  assert.equal(await home.from(notes).where(notes.search('"quot')).count(), 1)
  if (false) {
    // @ts-expect-error no index on comments
    comments.search('hi')
    // @ts-expect-error a notes match cannot be used on comments
    home.from(comments).where(notes.search('hi'))
  }
})

test('a remote edit changes local results without sending or replacing the private draft', async t => {
  const host = await testServer()
  t.after(() => host.close())
  const config = {
    file: ':memory:', server: host.server, identity: 'demo', token: async () => 'local-test',
    realtime: false, pollInterval: false,
  } as const
  await using first = await open(config)
  await using second = await open(config)
  const source = first.notebook('search')
  const mirror = second.notebook('search')
  const signal = AbortSignal.timeout(10_000)
  const live = mirror.from(notes).where(notes.search('東京駅')).watch()
  let result: string[] | undefined
  const stop = live.subscribe(() => {
    const current = live.current
    if (current.state === 'ready') result = current.value.map(r => r.id)
  })
  t.after(stop)
  async function expect(ids: string[]) {
    while (JSON.stringify(result) !== JSON.stringify(ids)) await delay(10, undefined, { signal })
  }
  await expect([])
  await source.insert(notes, { id: 'coffee', title: '東京駅前', draft: 'Private memo' })
  await source.sync({ signal })
  await mirror.sync({ signal })
  await expect(['coffee'])
  assert.equal(await mirror.from(notes).where(notes.search('Private')).count(), 0)
  await mirror.byKey(notes, 'coffee').update({ draft: 'My memo' })
  await source.byKey(notes, 'coffee').update({ title: 'Coffee' })
  await source.sync({ signal })
  await mirror.sync({ signal })
  await expect([])
  assert.equal((await mirror.from(notes).where(notes.search('my memo')).first())?.id, 'coffee')
  await source.byKey(notes, 'coffee').delete()
  await source.sync({ signal })
  await mirror.sync({ signal })
  assert.equal(await mirror.from(notes).where(notes.search('my memo')).count(), 0)
})
