import assert from 'node:assert/strict'
import { test } from 'node:test'
import { notes as testServer } from '../../../native/test/host.ts'
import { ColorCode } from '../../../examples/fieldbook/color/index.ts'
import { pages, stock, open, space } from '../../../examples/fieldbook/generated/mofu.ts'
import { RichText } from '../../rich-text/src/index.ts'
import { OrderedList } from '../../ordered-list/src/index.ts'
import { GeoPoint, near } from '../../spatial/src/index.ts'
import { sqlite } from '../src/node.ts'

test('the generated ORM exchanges all four extensions with a SQLite Durable Object', async (t) => {
  const host = await testServer(true)
  t.after(host.close)
  const room = 'examples'
  const prep = await fetch(new URL('/prepare/' + room, host.server))
  assert.equal(await prep.text(), 'ok')
  const signal = AbortSignal.timeout(12_000)
  const device = async (token: string) => {
    const database = sqlite()
    const db = await open({ database, identity: 'demo', server: host.server, token: async () => token, pollInterval: false })
    t.after(async () => {
      db.close()
      await database.close()
    })
    const actor = db.actor(space, room)
    const sync = () => actor.sync({ signal })
    const page = db.from(pages).where(pages.c.id.eq('one'))
    const coffee = db.from(stock).where(stock.c.id.eq('coffee'))
    await sync()
    return { db, sync, page, coffee, quantity: async () => (await coffee.first())!.quantity }
  }
  const phone = await device('phone')
  const tablet = await device('tablet')
  const guest = await device('reader')
  const body = new RichText().insert(0, 'ABC')
  const checklist = new OrderedList().append('first').append('second').append('third')
  assert.throws(() => new ColorCode('#00gg00'), /RRGGBB/)
  const accent = new ColorCode('#1A2B3C')
  await phone.db.insert(pages, {
    id: 'one',
    title: 'work',
    space: room,
    body,
    checklist,
    location: new GeoPoint(0, 179.99),
    accent,
  })
  await Promise.all([phone.sync(), phone.sync()])
  await tablet.sync()
  const copy = await tablet.page.first()
  assert.equal(copy?.body.text, 'ABC')
  assert.equal(copy?.accent?.hex, accent.hex)
  assert.equal(await tablet.page.where(pages.c.accent.eq(accent)).count(), 1)
  assert.equal(await tablet.page.where(near(pages.c.location, new GeoPoint(0, -179.99), 2300)).count(), 1)
  assert.equal(await tablet.page.where(near(pages.c.location, new GeoPoint(0, -179.99), 2000)).count(), 0)
  const moving = checklist.items[0]!.id
  const eligible = await phone.quantity(),
    theirs = await tablet.quantity()
  assert.equal(eligible.available('phone'), 4)
  assert.equal(theirs.remaining, 10)
  await Promise.all([
    phone.page.update({ body: body.insert(2, '🐈'), checklist: checklist.move(moving, 2) }),
    tablet.page.update({ body: body.format(0, 3, 'bold', 'yes'), checklist: checklist.set(moving, 'updated') }),
    phone.coffee.update({ quantity: eligible.spend('phone', 4, 'sale1') }),
    tablet.coffee.update({ quantity: theirs.spend('tablet', 3, 'sale2') }),
  ])
  await Promise.all([phone.sync(), tablet.sync()])
  await phone.sync()
  await tablet.sync()
  for (const peer of [phone, tablet]) {
    const row = (await peer.page.first())!
    assert.deepEqual(row.body.runs, [
      { text: 'AB', marks: { bold: 'yes' } },
      { text: '🐈', marks: {} },
      { text: 'C', marks: { bold: 'yes' } },
    ])
    assert.deepEqual(row.checklist.values, ['second', 'third', 'updated'])
    assert.equal((await peer.quantity()).remaining, 3)
    await assert.rejects(peer.page.update({ body }), /operation changed/)
  }
  // A guest gets the same rows, but has no verified installation.
  await guest.sync()
  const quantity = await guest.quantity()
  // Writing through another SQLite client bypasses the local TypeScript codec.
  // The generated actor still rejects the invalid color and restores the row.
  await guest.db.sql("UPDATE pages SET accent='not-a-color' WHERE id='one'")
  await guest.sync()
  assert.equal((await guest.page.first())?.accent?.hex, accent.hex)
  assert.equal((await guest.db.delivery().get()).failures, 1)
  await guest.coffee.update({ quantity: quantity.spend('desktop', 1, 'forged') })
  await guest.sync()
  assert.equal((await guest.quantity()).remaining, 3)
  await guest.coffee.update({ quantity: quantity.replenish(1, 'forged2') })
  await guest.sync()
  assert.equal((await guest.quantity()).remaining, 3)
  await guest.coffee.delete()
  await guest.sync()
  assert.equal((await guest.quantity()).remaining, 3)
  await guest.db.sql("UPDATE pages SET location=? WHERE id='one'", ['[1,1,1,0,0]'])
  await guest.sync()
  await phone.sync()
  assert.equal((await phone.page.first())?.location?.longitude, 179.99)
})

test('a restored file cannot resubmit spent rights, including when the client id changes', async (t) => {
  const { mkdtempSync, rmSync, copyFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const folder = mkdtempSync(join(tmpdir(), 'mofu-restore-'))
  const room = crypto.randomUUID()
  const host = await testServer(true)
  t.after(async () => {
    await host.close()
    rmSync(folder, { recursive: true, force: true })
  })
  assert.equal(await (await fetch(new URL('/prepare/' + room, host.server))).text(), 'ok')
  const run = async (file: string, online: boolean) => {
    const database = sqlite(join(folder, file))
    const db = await open({
      database,
      identity: 'demo',
      ...(online && { server: host.server, token: async () => 'phone' }),
      pollInterval: false,
    })
    const coffee = db.from(stock).where(stock.c.id.eq('coffee'))
    const read = async () => (await coffee.first())!.quantity
    const sale = async (request: string) => coffee.update({ quantity: (await read()).spend('phone', 3, request) })
    return {
      db,
      read,
      sale,
      sync: () => db.actor(space, room).sync({ signal: AbortSignal.timeout(5000) }),
      close: async () => {
        db.close()
        await database.close()
      },
    }
  }
  const seed = await run('first', true)
  await seed.sync()
  assert.equal((await seed.read()).available('phone'), 4)
  await seed.close()
  for (const name of ['stale', 'new']) copyFileSync(join(folder, 'first'), join(folder, name))

  const first = await run('first', true)
  await first.sale('receipt1')
  await first.sync()
  assert.equal((await first.read()).remaining, 7)
  await first.close()

  for (const name of ['stale', 'new']) {
    const offline = await run(name, false)
    if (name === 'new') await offline.db.sql('UPDATE mofu_client SET client=?', [crypto.randomUUID()])
    await offline.sale('another')
    await offline.close()
    const restored = await run(name, true)
    try {
      await restored.sync()
      await restored.sync()
      const [failure] = await restored.db.sql('SELECT outcome FROM mofu_outcomes')
      assert.equal(JSON.parse(String(failure?.outcome)).outcome.kind, name === 'stale' ? 'removed' : 'rejected')
      const q = await restored.read()
      assert.equal(q.remaining, 7)
      assert.equal(q.available('phone'), 1)
      assert.equal(q.spend('phone', 3, 'receipt1'), q)
      assert.equal(q.available('fresh-installation'), 0)
    } finally {
      await restored.close()
    }
  }
  const verify = await run('check', true)
  try {
    await verify.sync()
    assert.equal((await verify.read()).remaining, 7)
  } finally {
    await verify.close()
  }
})
