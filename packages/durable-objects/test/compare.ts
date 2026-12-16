import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client, Host, until } from './host.ts'

// The ways of `packages/server/test/ways.ts`, each in workerd on this machine: what a write costs, what a reconnect
// costs, what is kept, one very large transaction, and a device on a slow link while the app goes on writing.
// `node test/compare.ts costs|large|slow`, and `WAYS=rows,still` for some of them.

const names = (process.env.WAYS ?? 'rows,still,log,keys').split(',')
const open = async (way: string, keep = 1_000_000) => new Host(mkdtempSync(join(tmpdir(), 'mofu-')), { way, keep }).start()
const close = async (w: Host) => {
  await w.stop()
  rmSync(w.folder, { recursive: true })
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const MB = (bytes: number) => Math.round(bytes / 1e5) / 10
const memory = (w: Host) => Number(execFileSync('ps', ['-o', 'rss=', '-p', String(w.process!.pid)]).toString()) * 1024
const fill = async (w: Host, rows: number, size: number) => {
  for (let from = 0; from < rows; from += 10_000) await w.tell('insert', { from, rows: Math.min(10_000, rows - from), size })
}

/** A device on a link of so many bytes a second. It keeps no rows: what it would hold, and when, is all that is looked at. */
class Slow {
  views: { at: number; version: number }[] = []
  bytes = 0
  full = 0
  private ws: WebSocket
  private queue = Promise.resolve()
  began = performance.now()
  constructor(w: Host, rate: number, cursor?: { actor: string; version: number }) {
    this.ws = new WebSocket(`ws://${w.at}/?as=alice`)
    this.ws.addEventListener('open', () => this.ws.send(JSON.stringify({ type: 'hello', contract: 'one', client: 'slow', actor: cursor?.actor ?? null, cursor: cursor?.version ?? null, syncedIdentity: 'alice' })))
    this.ws.addEventListener('message', (e) => {
      const data = e.data as string
      this.queue = this.queue.then(async () => {
        if (rate < Infinity) await wait((data.length / rate) * 1000)
        this.bytes += data.length
        const m = JSON.parse(data)
        if (m.type !== 'changes') return
        if (!m.more) this.views.push({ at: performance.now(), version: m.version })
        if ((m.more || m.next) && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: 'next' }))
      })
    })
  }
  close() {
    this.ws.close()
  }
}

const costs = async (way: string) => {
  const out: Record<string, string | number> = {}
  // A log is trimmed as it grows, one entry for each that comes, as it is in the long run.
  const w = await open(way, 30)
  const a = new Client(w, 'a', 'alice')
  await a.settle()
  await fill(w, 10_000, 200)
  for (let i = 0; i < 40; i++) await w.tell('rewrite', { from: i, rows: 1, times: 10_000, size: 200 })
  await until('it has them', () => a.rows.size === 10_000)
  const of = async (what: string, body: () => unknown) => {
    await a.settle()
    await w.tell('count')
    await body()
    await wait(50)
    const { read, written } = await w.tell('count')
    out[what] = `${read} / ${written}`
  }
  const pushed = (body: () => void) => async () => (body(), await a.settle())
  await of('a device inserts', pushed(() => a.insert('x', 'One')))
  await of('a device updates', pushed(() => a.set('x', 'title', 'Two')))
  await of('a device deletes', pushed(() => a.delete('x')))
  for (const rows of [1, 10, 1000]) await of(`the app updates ${rows}`, () => w.tell('rewrite', { from: 50, rows, times: 10_000, size: 200 }))
  const s = new Slow(w, 1)
  await wait(300)
  await of('the same 10, while one is sent parts', () => w.tell('rewrite', { from: 9000, rows: 10, times: 10_000, size: 201 }))
  s.close()
  await close(w)

  const r = await open(way)
  await fill(r, 10_000, 200)
  out['stored, 10,000 rows made (MB)'] = MB((await r.tell('sizes')).database)
  const b = new Client(r, 'b', 'alice')
  await b.settle()
  b.disconnect()
  await r.tell('rewrite', { from: 0, rows: 10, times: 10_000, size: 200 })
  await r.tell('count')
  await b.settle()
  const { read } = await r.tell('count')
  out['a device that missed 10 rows: read'] = read
  for (let i = 0; i < 50; i++) await r.tell('rewrite', { from: i * 1000, rows: 1000, times: 10_000, size: 200 })
  out['stored, and each written 5 times more (MB)'] = MB((await r.tell('sizes')).database)
  await close(r)
  return out
}

/** One transaction that writes every row, with a device connected and another that writes. */
const large = async (way: string) => {
  const w = await open(way)
  await fill(w, 50_000, 200)
  const a = new Client(w, 'a', 'alice')
  a.keepsNothing = true
  await a.settle()
  await w.stop(), await w.start()
  a.disconnect()
  await a.settle()
  await wait(1000)
  const before = memory(w)
  let peak = before
  const watch = setInterval(() => (peak = Math.max(peak, memory(w))), 10)
  const began = performance.now()
  const { ms, version } = await w.tell('rewrite', { from: 0, rows: 50_000, times: 50_000, size: 200 })
  await a.settle(version)
  const took = performance.now() - began
  clearInterval(watch)
  const s = await w.tell('sizes')
  await close(w)
  return { 'held the actor (ms)': ms, 'until the device has it (ms)': Math.round(took), 'peak (MB)': MB(peak - before), 'stored (MB)': MB(s.database) }
}

const RATE = 1_000_000
const slow = async (way: string, perSecond: number, seconds: number, returning: boolean) => {
  const rows = 50_000
  const w = await open(way)
  await fill(w, rows, 200)
  const writer = new Client(w, 'writer', 'alice')
  writer.keepsNothing = true
  await writer.settle()
  const cursor = { actor: writer.actor!, version: writer.cursor! }
  // Everything has changed since a device that returns was here.
  if (returning) for (let i = 0; i < rows; i += 10_000) await w.tell('rewrite', { from: i, rows: 10_000, times: rows, size: 200 })
  await w.stop(), await w.start()
  writer.disconnect()
  await writer.settle()
  await wait(1000)
  const before = memory(w)
  let peak = before
  const watch = setInterval(() => (peak = Math.max(peak, memory(w))), 20)
  const waits: number[] = []
  const made: { at: number; version: number }[] = [{ at: performance.now(), version: (await w.tell('version')).version }]
  let going = true
  const asking = (async () => {
    for (let i = 0; going; i++) {
      const t = performance.now()
      writer.insert(`w${i}`, 'x')
      await until('it is answered', () => writer.outbox.length === 0, 60_000)
      waits.push(performance.now() - t)
      await wait(50)
    }
  })()
  const base = await w.tell('sizes')
  const s = new Slow(w, RATE, returning ? cursor : undefined)
  let beside = 0
  const end = s.began + seconds * 1000
  for (let n = 0; performance.now() < end; n++) {
    const each = perSecond / 10
    if (each) made.push({ version: (await w.tell('rewrite', { from: n * each, rows: each, times: rows, size: 200 })).version, at: performance.now() })
    if (n % 10 === 0) {
      const z = await w.tell('sizes')
      beside = Math.max(beside, z.kept.bytes + z.log.bytes - base.log.bytes)
    }
    await wait(Math.max(0, s.began + (n + 1) * 100 - performance.now()))
  }
  const stopped = performance.now()
  // How old what the device shows is, at each moment since it first showed anything, and at its worst.
  const view = (at: number) => s.views.findLast((v) => v.at <= at)
  const age = (at: number) => {
    const v = view(at)
    if (!v) return undefined
    const later = made.find((m) => m.version > v.version)
    return later ? Math.max(0, at - later.at) / 1000 : 0
  }
  const first = s.views[0]
  const ages = first ? Array.from({ length: 200 }, (_, i) => age(first.at + ((stopped - first.at) * i) / 199)!) : []
  const bytes = s.bytes
  going = false
  await asking
  const { version } = await w.tell('version')
  const all = await until('it has all', () => (s.views.at(-1)?.version ?? -1) >= version, 90_000).then(() => (performance.now() - stopped) / 1000, () => undefined)
  clearInterval(watch)
  s.close()
  await close(w)
  const r = (x: number | undefined) => (x === undefined ? 'never' : Math.round(x * 10) / 10)
  return {
    way, device: returning ? 'returns' : 'new', 'rows/s': perSecond, 'first view (s)': r(first && first.at <= stopped ? (first.at - s.began) / 1000 : undefined), views: s.views.filter((v) => v.at <= stopped).length,
    'oldest shown (s)': ages.length ? r(Math.max(...ages)) : 'nothing', 'all, after the writes end (s)': r(all), 'sent (MB)': MB(bytes), 'peak (MB)': MB(peak - before), 'kept beside (MB)': MB(beside), 'longest wait (ms)': Math.round(Math.max(...waits)),
  }
}

const only = process.argv[2]
if (!only || only === 'costs') {
  const table: Record<string, Record<string, unknown>> = {}
  for (const way of names) for (const [what, v] of Object.entries(await costs(way))) (table[what] ??= {})[way] = v
  console.table(table)
}
if (!only || only === 'large') {
  const table: Record<string, unknown> = {}
  for (const way of names) table[way] = await large(way)
  console.table(table)
}
if (!only || only === 'slow') {
  const out = []
  for (const returning of [false, true]) {
    for (const perSecond of [0, 1000, 5000]) {
      for (const way of names.filter((n) => n !== 'keys')) {
        const r = await slow(way, perSecond, 60, returning)
        console.log(JSON.stringify(r))
        out.push(r)
      }
    }
  }
  console.table(out)
}
