// New devices take 50,000 rows of 200 bytes at once while the app writes 100 of them at a time, on a deployed
// actor. Cloudflare says nothing of an object's memory to the object: what is looked at is whether it lives, since one
// over 128 MB is stopped. Its own figures are in the dashboard. `MEASURE_URL` and `MEASURE_KEY` say where it is.

import { heard, plain } from '../test/host.ts'

const { MEASURE_URL: at, MEASURE_KEY: key } = process.env
if (!at || !key) throw new Error('MEASURE_URL and MEASURE_KEY are needed')
const ROWS = Number(process.env.ROWS ?? 50_000)
const run = Date.now().toString(36)
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

const scene = async (devices: number) => {
  const query = `?key=${key}&actor=${run}-${devices}`
  const tell = async (what: string, about: object = {}) => {
    const r = await fetch(`${at}/do/${what}${query}`, { method: 'POST', body: JSON.stringify(about) })
    const made = (await r.json()) as any
    if (!r.ok) throw new Error(`${what}: ${JSON.stringify(made)}`)
    return made
  }
  for (let from = 0; from < ROWS; from += 5000) await tell('insert', { from, rows: Math.min(5000, ROWS - from), size: 200 })
  const { database } = await tell('sizes')
  const born = await tell('born')
  await tell('count')
  const began = performance.now()
  const views: number[] = []
  let closed = 0
  const sockets = Array.from({ length: devices }, (_, i) => {
    const ws = new WebSocket(`${at.replace(/^http/, 'ws')}/${query}`)
    let seen = false
    ws.binaryType = 'arraybuffer'
    ws.addEventListener('open', () => ws.send(plain.fromDevice({ type: 'hello', contract: '01', client: `late${i}`, account: 'alice', actor: null, cursor: null, syncedIdentity: 'alice' })))
    ws.addEventListener('message', (e) => {
      const m = heard(e)
      if (m.type !== 'changes') return
      if (m.more) ws.send(plain.fromDevice({ type: 'next' }))
      else if (!seen) (seen = true), views.push((performance.now() - began) / 1000)
    })
    ws.addEventListener('close', () => void (!seen && closed++))
    return ws
  })
  let changed = 0
  let copiesMB = 0
  let slowest = 0
  const failures: string[] = []
  for (let n = 0; views.length + closed < devices && performance.now() - began < 120_000; n++) {
    const t = performance.now()
    try {
      await tell('rewrite', { from: n * 100, rows: 100, times: ROWS, size: 200 })
      changed += 100
      slowest = Math.max(slowest, performance.now() - t)
      if (n % 5 === 0) copiesMB = Math.max(copiesMB, (await tell('sizes')).copies.bytes / 1e6)
    } catch (e) {
      failures.push(String(e))
      if (failures.length > 5) break
    }
    await wait(Math.max(0, 100 - (performance.now() - t)))
  }
  const lived = (await tell('born')) === born
  const counted = await tell('count')
  for (const s of sockets) s.close()
  const round = (x: number) => Math.round(x * 10) / 10
  return { devices, databaseMB: round(database / 1e6), lived, closed, firstView: views.length ? `${round(Math.min(...views))}-${round(Math.max(...views))} s` : 'none', changed, writtenPerChange: round(counted.written / changed), copiesMB: round(copiesMB), slowestWriteMs: Math.round(slowest), failures: failures[0] ?? '' }
}

const out = []
for (const devices of [1, 5, 20]) out.push(await scene(devices))
console.table(out)
