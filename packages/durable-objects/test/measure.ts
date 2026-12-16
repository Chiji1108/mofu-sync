import { mkdtempSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { connect as dial, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client, Host, until } from './host.ts'

// What an actor costs, in workerd on this machine: rows read and written for each kind of change, and the time and
// memory of sending a large difference, with what it does to a device that writes meanwhile. `pnpm measure`.

const open = async () => new Host(mkdtempSync(join(tmpdir(), 'mofu-'))).start()
const close = async (w: Host) => {
  await w.stop()
  rmSync(w.folder, { recursive: true })
}
const MB = (bytes: number) => Math.round(bytes / 1e5) / 10
const memory = (w: Host) => Number(execFileSync('ps', ['-o', 'rss=', '-p', String(w.process!.pid)]).toString()) * 1024
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

const rows = async () => {
  const out: object[] = []
  for (const mode of ['none', 'well', 'throws'] as const) {
    const w = await open()
    if (mode !== 'none') await w.tell('mode', { mode })
    const [a, b] = [new Client(w, 'a', 'alice'), new Client(w, 'b', 'bob')]
    await a.settle(), await b.settle()
    await w.tell('insert', { rows: 10_000, from: 1000 })
    await until('both have them', () => a.rows.size === 10_000 && b.rows.size === 10_000)
    const of = async (what: string, body: () => unknown) => {
      await w.tell('count')
      await body()
      await wait(50)
      out.push({ changed: mode, what, ...(await w.tell('count')) })
    }
    const pushed = (body: () => void) => async () => (body(), await a.settle())
    if (mode !== 'throws') {
      await of('a device inserts a row', pushed(() => a.insert('x', 'One')))
      await of('a device updates a column', pushed(() => a.set('x', 'title', 'Two')))
      await of('a device updates it again', pushed(() => a.set('x', 'title', 'Three')))
      await of('a device deletes a row', pushed(() => a.delete('x')))
    }
    await of('the app updates 1 row', () => w.tell('touch', { from: 1000, rows: 1, values: { title: 'a' } }))
    await of('the app updates 10 rows', () => w.tell('touch', { from: 1000, rows: 10, values: { title: 'b' } }))
    if (mode === 'none') {
      const c = new Client(w, 'c', 'alice')
      await of('a new device takes 10,000 rows', () => c.settle())
      await of('a device connects that missed nothing', () => c.connect().then(() => c.settle()))
      c.disconnect()
      await w.tell('touch', { from: 2000, rows: 10, values: { title: 'c' } })
      await of('a device connects that missed 10 of 10,000 rows', () => c.settle())
      out.push({ what: 'bytes of metadata in a row', rows: await w.tell('metadata') })
    }
    await close(w)
  }
  return out
}

/** A device that says hello and then reads nothing. */
const deaf = (w: Host, id: string) => new Promise<Socket>((done) => {
  const s = dial(Number(w.at.split(':')[1]), '127.0.0.1')
  s.write(`GET /?as=alice HTTP/1.1\r\nHost: ${w.at}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`)
  s.once('data', () => {
    s.pause()
    const hello = Buffer.from(JSON.stringify({ type: 'hello', contract: 'one', client: id, actor: null, cursor: null, syncedIdentity: 'alice' }))
    const head = hello.length < 126 ? Buffer.from([0x81, 0x80 | hello.length]) : Buffer.from([0x81, 0xfe, hello.length >> 8, hello.length & 255])
    s.write(Buffer.concat([head, Buffer.alloc(4), hello]))
    done(s)
  })
})

const large = async (count: number, size: number, devices: number, how: 'reads' | 'reads nothing' | 'is told a change of every row') => {
  const w = await open()
  for (let from = 0; from < count; from += 10_000) await w.tell('insert', { from, rows: Math.min(10_000, count - from), size })
  const { bytes } = await w.tell('state').catch(() => ({ bytes: 0 }))
  const writer = new Client(w, 'writer', 'alice')
  writer.keepsNothing = true
  await writer.settle()
  // The process is begun again, so that only what the sending takes is seen; the writer has what there is, and goes on.
  await w.stop()
  await w.start()
  writer.disconnect()
  await writer.settle()
  const late = Array.from({ length: devices }, (_, i) => new Client(w, `late${i}`, 'alice'))
  const told = how === 'is told a change of every row'
  if (told) for (const c of late) (c.keepsNothing = true), await c.settle()
  await wait(1500)
  const before = memory(w)
  let peak = before
  const watch = setInterval(() => (peak = Math.max(peak, memory(w))), 10)
  const waits: number[] = []
  let going = true
  const writing = (async () => {
    for (let i = 0; going; i++) {
      const t = performance.now()
      writer.insert(`w${i}`, 'written meanwhile')
      await until('it is answered', () => writer.outbox.length === 0, 120_000)
      waits.push(performance.now() - t)
      await wait(5)
    }
  })()
  await wait(300)
  const quiet = waits.splice(0)
  const began = performance.now()
  const sockets: Socket[] = []
  let took = 0
  if (how === 'reads') {
    await Promise.all(late.map((c) => c.settle()))
    took = performance.now() - began
  } else if (told) {
    await w.tell('touch', { rows: count, values: { state: 'done' } })
    const { version } = await w.tell('version')
    await Promise.all(late.map((c) => c.settle(version)))
    took = performance.now() - began
  } else {
    for (const c of late) sockets.push(await deaf(w, c.id))
    await wait(5000)
  }
  going = false
  await writing
  clearInterval(watch)
  for (const s of sockets) s.destroy()
  const ms = (x: number) => Math.round(x * 10) / 10
  const middle = (xs: number[]) => ms([...xs].sort((x, y) => x - y)[xs.length >> 1] ?? 0)
  await close(w)
  return { rows: count, databaseMB: MB(bytes), devices, how, idleMB: MB(before), seconds: took ? ms(took / 1000) : undefined, peakMB: MB(peak - before), messages: late[0]!.messages || undefined, writeBefore: middle(quiet), writeMeanwhile: middle(waits), writeLongest: ms(Math.max(...waits)) }
}

const only = process.argv[2]
if (!only || only === 'rows') console.table((await rows()).map((r) => ({ ...r, ...('rows' in r && { rows: JSON.stringify(r.rows) }) })))
if (!only || only === 'large') {
  const out = []
  for (const [count, size, devices, how] of [[10_000, 200, 1, 'reads'], [50_000, 200, 1, 'reads'], [200_000, 200, 1, 'reads'], [50_000, 200, 5, 'reads'], [50_000, 200, 1, 'reads nothing'], [200_000, 200, 1, 'reads nothing'], [50_000, 200, 5, 'reads nothing'], [50_000, 200, 5, 'is told a change of every row']] as const) {
    const r = await large(count, size, devices, how)
    console.log(JSON.stringify(r))
    out.push(r)
  }
  console.table(out)
}
