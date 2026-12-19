import { mkdtempSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { connect as dial, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from '@mofu-sync/server'
import { Client, Host, heard, plain, until } from './host.ts'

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
      for (const room of ['a', 'b']) await w.tell('lines', { room, rows: 5000 })
      await of('the app inserts a line of a paged table', () => w.tell('lines', { room: 'a', rows: 1, from: 5000 }))
      let page: Page
      await of('a device asks for the newest of 5,001 lines', async () => (page = await c.ask({ type: 'ask', request: 0, table: 'lines', partition: 'a' })))
      await of('and for those before them', async () => (page = await c.ask({ type: 'ask', request: 1, table: 'lines', partition: 'a', before: page.ranges[0]!.after })))
      out.push({ what: 'the last page has', rows: page!.rows.length })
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
    const hello = plain.fromDevice({ type: 'hello', contract: '01', client: id, account: 'alice', actor: null, cursor: null, syncedIdentity: 'alice' })
    // A frame of bytes, and the last of its message.
    const head = hello.length < 126 ? Buffer.from([0x82, 0x80 | hello.length]) : Buffer.from([0x82, 0xfe, hello.length >> 8, hello.length & 255])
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

/** A device on a link of so many bytes a second. It keeps no rows: when it has a view, and of which version, is all that is looked at. */
class Slow {
  views: { at: number; version: number }[] = []
  closed = false
  private ws: WebSocket
  began = performance.now()
  /** `stops`: it asks for nothing after its first part. */
  constructor(w: Host, id: string, rate: number, stops = false) {
    let queue = Promise.resolve()
    this.ws = new WebSocket(`ws://${w.at}/?as=alice`)
    this.ws.binaryType = 'arraybuffer'
    this.ws.addEventListener('open', () => this.ws.send(plain.fromDevice({ type: 'hello', contract: '01', client: id, account: 'alice', actor: null, cursor: null, syncedIdentity: 'alice' })))
    this.ws.addEventListener('close', () => (this.closed = true))
    this.ws.addEventListener('message', (e) => {
      const bytes = (e.data as ArrayBuffer).byteLength
      const m = heard(e)
      queue = queue.then(async () => {
        await wait((bytes / rate) * 1000)
        if (m.type !== 'changes') return
        if (!m.more) this.views.push({ at: performance.now(), version: m.version })
        else if (!stops && this.ws.readyState === WebSocket.OPEN) this.ws.send(plain.fromDevice({ type: 'next' }))
      })
    })
  }
  close() {
    this.ws.close()
  }
}

/** New devices that begin one after another, each on 1 MB a second, while the app writes over 1,000 rows a second of 50,000. */
const several = async (devices: number, apart: number, limits: { partTimeout?: number; copiesMaxBytes?: number } = {}, stops = false) => {
  const rows = 50_000
  const w = await open()
  await w.tell('mode', { limits })
  for (let from = 0; from < rows; from += 10_000) await w.tell('insert', { from, rows: 10_000, size: 200 })
  await w.stop(), await w.start()
  const before = memory(w)
  const { database } = await w.tell('sizes')
  await w.tell('count')
  const began = performance.now()
  const late: Slow[] = []
  const out = { devices, apart, stops, ...limits, changed: 0, copies: 0, copiesMB: 0, closed: 0, databaseMB: MB(database), grewMB: 0, peakMB: 0, firstView: '', written: 0, perChange: 0, left: 0 }
  for (let n = 0; ; n++) {
    while (late.length < devices && performance.now() - began >= late.length * apart) late.push(new Slow(w, `late${late.length}`, 1_000_000, stops))
    if (late.length === devices && late.every((s) => s.closed || s.views.length > 0)) break
    await w.tell('rewrite', { from: n * 100, rows: 100, times: rows, size: 200 })
    out.changed += 100
    const { copies, database: now } = await w.tell('sizes')
    out.copies = Math.max(out.copies, copies.rows)
    out.copiesMB = Math.max(out.copiesMB, MB(copies.bytes))
    out.grewMB = Math.max(out.grewMB, MB(now - database))
    out.peakMB = Math.max(out.peakMB, MB(memory(w) - before))
    await wait(Math.max(0, began + (n + 1) * 100 - performance.now()))
  }
  await wait(300)
  const first = late.filter((s) => s.views.length > 0).map((s) => (s.views[0]!.at - s.began) / 1000)
  out.firstView = first.length ? `${Math.min(...first).toFixed(1)}-${Math.max(...first).toFixed(1)}` : 'none'
  out.closed = late.filter((s) => s.closed).length
  out.written = (await w.tell('count')).written
  out.perChange = Math.round((out.written / out.changed) * 100) / 100
  out.left = (await w.tell('sizes')).copies.rows
  for (const s of late) s.close()
  await close(w)
  return out
}

/** A page of one line with so many marks that follow it, and what they cost beside that. */
const following = async (marks: number) => {
  const w = await open()
  await w.tell('lines', { room: 'a', rows: 1 })
  for (let from = 0; from < marks; from += 10_000) await w.tell('marks', { key: ['a0'], from, rows: Math.min(10_000, marks - from) })
  await w.stop(), await w.start()
  const c = new Client(w, 'c', 'alice')
  await c.settle()
  await wait(500)
  const before = memory(w)
  let peak = before
  const watch = setInterval(() => (peak = Math.max(peak, memory(w))), 5)
  const out: Record<string, unknown> = { marks }
  const counting = async <T>(body: () => Promise<T>) => {
    await w.tell('count')
    const began = performance.now()
    const made = await body()
    return { made, ms: Math.round(performance.now() - began), ...((await w.tell('count')) as { read: number; written: number }) }
  }
  const page = await counting(() => Promise.race([c.ask({ type: 'ask', request: 0, table: 'lines', partition: 'a' }), wait(20_000).then(() => undefined)]))
  clearInterval(watch)
  Object.assign(out, { rows: page.made?.rows.length ?? 'no answer', pageMB: MB(JSON.stringify(page.made ?? '').length), pageMs: page.ms, pageRead: page.read, peakMB: MB(peak - before), open: c.open })
  const one = await counting(() => w.tell('marks', { key: ['a0'], from: marks, rows: 1 }))
  const gone = await counting(() => w.tell('remove', { key: ['a0'] }))
  Object.assign(out, { insertRead: one.read, insertWritten: one.written, deleteMs: gone.made.ms, deleteRead: gone.read, deleteWritten: gone.written, left: gone.made.marks })
  await close(w)
  return out
}

const only = process.argv[2]
if (!only || only === 'following') {
  const out = []
  for (const marks of [10, 1000, 5000]) out.push(await following(marks))
  console.table(out)
}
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
if (!only || only === 'several') {
  const out = []
  for (const given of [[1, 0], [5, 0], [5, 4000], [20, 1000], [1, 0, { partTimeout: 20_000 }, true], [5, 4000, { copiesMaxBytes: 2_000_000 }]] as const) {
    const r = await several(...(given as unknown as Parameters<typeof several>))
    console.log(JSON.stringify(r))
    out.push(r)
  }
  console.table(out)
}
