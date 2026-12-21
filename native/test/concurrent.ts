// Three independently built clients make offline edits to the same rows.
// Freeze the three real push requests, commit a fourth edit, then choose
// the delivery order. Each client verifies its own replica after catch-up.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { notes } from './host.ts'
import { ColorCode } from '../../examples/fieldbook/color/index.ts'
import { run } from './fieldbook.ts'
import { testLink } from '../../packages/testing/src/index.ts'
import { open, pages, stock } from '../../examples/fieldbook/generated/mofu.ts'
import { OrderedList } from '../../packages/ordered-list/src/index.ts'
import { RichText } from '../../packages/rich-text/src/index.ts'
import { GeoPoint } from '../../packages/spatial/src/index.ts'
import { sqlite } from '../../packages/orm/src/node.ts'

const programs = ['gradle', 'swift', 'cargo'] as const
const order = process.argv[2]?.split(',') ?? [...programs]
assert.deepEqual([...order].sort(), [...programs].sort(), 'Specify the three commands in delivery order, separated by commas')
const room = crypto.randomUUID()
const host = await notes(true)
const folder = mkdtempSync(join(tmpdir(), 'mofu-concurrent-'))
const database = sqlite()
const links: Awaited<ReturnType<typeof testLink>>[] = []
const runs: Promise<void>[] = []
try {
  const response = await fetch(new URL('/prepare/' + room, host.server))
  assert.equal(await response.text(), 'ok')
  const db = await open({ database, identity: 'demo', server: host.server, token: async () => 'reader', pollInterval: false })
  try {
    const actor = db.space(room)
    const sync = () => actor.sync({ signal: AbortSignal.timeout(10_000) })
    await actor.insert(pages, {
      id: 'one',
      title: 'shared',
      body: new RichText().insert(0, 'A😀B'),
      checklist: new OrderedList().append('a').append('b').append('c'),
      location: new GeoPoint(0, 179.99),
      accent: new ColorCode('#1A2B3C'),
    })
    await sync()

    const devices = await Promise.all(
      programs.map(async (program) => {
        const link = await testLink(host.server)
        links.push(link)
        const fault = program === 'swift' ? 'lose' : program === 'gradle' ? 'duplicate' : undefined
        const push = link.pauseNext('push', fault)
        const file = join(folder, program)
        return { program, file, link, push, fault }
      }),
    )
    devices.sort((a, b) => order.indexOf(a.program) - order.indexOf(b.program))
    const children = Promise.all(
      devices.map(({ program, link, file }) => {
        const child = run(program, link.url, room, file)
        runs.push(child)
        return child
      }),
    )
    const timeout = AbortSignal.timeout(300_000)
    const deadline = new Promise<never>((_, reject) =>
      timeout.addEventListener('abort', () => reject(timeout.reason), { once: true }),
    )
    const edit = async () => {
      for (const device of devices) assert.equal((await device.push.entered)?.kind, 'push')
      await actor.from(pages).where({ id: 'one' }).update({ title: 'merged' })
      await sync()
      const readers = []
      for (const device of devices) {
        const pull = device.link.pauseNext('pull')
        readers.push(pull)
        device.push.release()
        assert.equal((await pull.entered)?.kind, 'pull')
        const sent = device.link.events.find((event) => event.kind === 'push')
        assert.equal(sent?.deliveries, device.fault === 'duplicate' ? 2 : 1)
        assert.equal(sent?.action, device.fault ?? 'pause')
        assert.equal(sent?.status, 200)
      }
      // All edits are committed. The Swift client still has no receipt.
      for (const pull of readers) pull.release()
      await children
    }
    await Promise.race([Promise.all([edit(), children]), deadline])
    await sync()
    const page = (await actor.from(pages).first())!
    assert.equal(page.title, 'merged')
    assert.equal(page.body.text.slice(0, 4), 'A😀B')
    const suffix = page.body.text.slice(4)
    assert.equal(Array.from(suffix).length, 4)
    for (const word of ['東京', '🐈', '🦀']) assert.ok(suffix.includes(word))
    assert.deepEqual(page.body.runs.slice(0, 3), [
      { text: 'A', marks: { bold: 'yes' } },
      { text: '😀', marks: { link: '/url' } },
      { text: 'B', marks: { italic: 'yes' } },
    ])
    assert.deepEqual(page.checklist.values, ['beta', 'a'])
    assert.equal(page.accent?.hex, '#DD5500')
    const supply = (await actor.from(stock).first())!.quantity
    assert.equal(supply.remaining, 4)
    assert.deepEqual(
      ['phone', 'tablet', 'desktop'].map((device) => supply.available(device)),
      [2, 0, 2],
    )
    for (const device of devices) {
      assert.equal(device.link.upgrades, 0)
      assert.equal(readFileSync(device.file, 'utf8'), page.body.text)
    }
    console.log(
      'Concurrent edits converged in all four SDKs.',
      order.join(' → '),
      page.body.text,
      'Stock',
      supply.remaining,
      'No upgrades.',
    )
  } finally {
    db.close()
  }
} finally {
  await Promise.all(links.map((link) => link.stop()))
  await Promise.allSettled(runs)
  await database.close()
  await host.close()
  rmSync(folder, { recursive: true, force: true })
}
