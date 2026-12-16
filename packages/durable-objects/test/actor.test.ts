import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client, Host, until } from './host.ts'

// The actor in workerd, the runtime Cloudflare runs: what happens when it is stopped, where the app throws, when it is
// put back to an earlier state, and when a change is very large.

const all: Host[] = []
const world = async () => {
  const w = new Host(mkdtempSync(join(tmpdir(), 'mofu-')))
  all.push(w)
  return w.start()
}
after(async () => {
  for (const w of all) {
    await w.stop()
    rmSync(w.folder, { recursive: true })
  }
})
/** Every device settles, and holds what the actor has for it. */
const same = async (w: Host, ...clients: Client[]) => {
  for (const c of clients) await c.settle()
  const state = await w.tell('state')
  for (const c of clients) {
    await c.settle(state.version)
    assert.deepEqual(c.held, state.rows.filter((r: { title: string }) => r.title !== 'secret' || c.identity === 'alice'))
  }
  return state
}

test('devices write and hold the same, and a row for one alone is sent to one alone', async () => {
  const w = await world()
  const [a, b] = [new Client(w, 'a', 'alice'), new Client(w, 'b', 'bob')]
  await a.settle(), await b.settle()
  a.insert('t', 'Buy milk')
  a.insert('s', 'secret')
  await a.settle()
  await until('the other hears', () => b.rows.has('t'))
  b.set('t', 'title', 'Buy oat milk'), a.vote('t'), b.vote('t')
  const state = await same(w, a, b)
  assert.deepEqual(state.rows.find((r: { id: string }) => r.id === 't'), { id: 't', title: 'Buy oat milk', state: 'open', votes: 2 })
  assert.equal(b.rows.has('s'), false)
})

test('stopped again and again while devices write, nothing is applied twice and nothing is lost', async () => {
  const w = await world()
  const clients = [new Client(w, 'a', 'alice'), new Client(w, 'b', 'alice'), new Client(w, 'c', 'bob')]
  for (const c of clients) await c.settle()
  clients[0]!.insert('count', 'votes')
  for (const c of clients) await c.settle()
  await until('all have the row', () => clients.every((c) => c.rows.has('count')))
  let votes = 0
  for (let round = 0; round < 150; round++) {
    for (const [i, c] of clients.entries()) {
      if (c.vote('count')) votes++
      if (round % 3 === i) c.insert(`k${round % 7}`, `${round}`)
      else if (round % 5 === i) c.delete(`k${round % 7}`)
      else c.set(`k${round % 7}`, 'state', `${round}.${i}`)
    }
    // Sometimes before the batch is read, and sometimes as it is being answered.
    if (round % 2) await new Promise((r) => setTimeout(r, round % 5))
    await w.tell('stop')
    for (const c of clients) if (round % 4 === 0 || !c.open) await c.connect().catch(() => {})
  }
  const state = await same(w, ...clients)
  assert.equal(state.rows.find((r: { id: string }) => r.id === 'count').votes, votes)
  assert.deepEqual(clients.map((c) => c.full), [1, 1, 1], 'a stop makes no device start over')
})

test('the process ends and another goes on from the same storage', async () => {
  const w = await world()
  const a = new Client(w, 'a', 'alice')
  await a.settle()
  a.insert('t', 'One')
  const was = await same(w, a)
  await w.stop()
  await w.start()
  await a.connect()
  a.vote('t')
  const state = await same(w, a)
  assert.deepEqual([state.version, state.rows[0].votes, a.full], [was.version + 1, 1, 1])
})

test('put back to an earlier state under a greater epoch, every device takes it whole and is handed what it had not sent', async () => {
  const w = await world()
  const [a, b] = [new Client(w, 'a', 'alice'), new Client(w, 'b', 'bob')]
  await a.settle()
  a.insert('t', 'One')
  await same(w, a, b)
  // The process is stopped for it, so that the copy is of one moment.
  await w.stop()
  cpSync(`${w.folder}/do`, `${w.folder}/copy`, { recursive: true })
  await w.start()
  a.insert('u', 'Two')
  await a.settle()
  await w.stop()
  rmSync(`${w.folder}/do`, { recursive: true })
  cpSync(`${w.folder}/copy`, `${w.folder}/do`, { recursive: true })
  await w.start(1)
  await until('the sockets of before are closed', () => !a.open && !b.open)
  a.insert('v', 'Never sent')
  const state = await same(w, a, b)
  assert.deepEqual([state.epoch, state.rows.map((r: { id: string }) => r.id), a.lost.map((o) => o.key[0]), a.full, b.full], [1, ['t'], ['v'], 2, 2])
  a.vote('t')
  assert.equal((await same(w, a, b)).rows[0].votes, 1)
})

test('`changed` throws and the sync goes on; mended, it is told everything once and in order', async () => {
  const w = await world()
  await w.tell('mode', { mode: 'throws' })
  const [a, b] = [new Client(w, 'a', 'alice'), new Client(w, 'b', 'bob')]
  await a.settle(), await b.settle()
  for (let i = 0; i < 5; i++) a.insert(`t${i}`, `${i}`), await a.settle()
  const broken = await same(w, a, b)
  assert.deepEqual([broken.version, broken.told, broken.events], [5, [], 5])
  assert.ok(broken.alarm < Date.now() + 61_000)
  await w.tell('mode', { mode: 'well' })
  a.insert('t5', '5')
  const state = await same(w, a, b)
  assert.equal(state.events, 0)
  assert.deepEqual(state.told.map((t: { version: number }) => t.version), [1, 2, 3, 4, 5, 6])
})

test('the actor is stopped inside `changed`: the change is undone, and made when the device sends it again', async () => {
  const w = await world()
  await w.tell('mode', { mode: 'stops' })
  const a = new Client(w, 'a', 'alice')
  await a.settle()
  a.insert('t', 'One')
  await until('the socket is gone', () => !a.open)
  assert.deepEqual(await w.tell('state').then((s) => [s.version, s.rows, s.told, s.events]), [0, [], [], 0])
  await w.tell('mode', { mode: 'well' })
  const state = await same(w, a)
  assert.deepEqual([state.version, state.told.length, a.results], [1, 1, [[1, 'applied']]])
})

test('a transaction of 50,000 rows is kept, told and sent whole, or not at all', async () => {
  const w = await world()
  await w.tell('mode', { mode: 'well' })
  const a = new Client(w, 'a', 'alice')
  await a.settle()
  const failed = await w.tell('insert', { rows: 50_000, size: 100, fail: true })
  assert.match(failed.error, /the app throws/)
  assert.deepEqual(await w.tell('state').then((s) => [s.version, s.rows.length, s.told.length]), [0, 0, 0])
  await w.tell('insert', { rows: 50_000, size: 100 })
  const state = await same(w, a)
  assert.deepEqual([state.version, a.rows.size, a.full], [50_000, 50_000, 1])
  assert.ok(state.told.length > 5)
  assert.equal(state.told.reduce((n: number, t: { changes: number }) => n + t.changes, 0), 50_000)
  // Cut off while it is being sent, the device has nothing of it, and begins again.
  const b = new Client(w, 'b', 'bob')
  await b.connect()
  await until('a part has come', () => b.messages > 2)
  await w.tell('stop')
  await same(w, a, b)
})

test('asleep with its sockets open, the actor wakes to a message, and goes on with both devices', async () => {
  const w = await world()
  const [a, b] = [new Client(w, 'a', 'alice'), new Client(w, 'b', 'bob')]
  await a.settle(), await b.settle()
  const born = await w.tell('born')
  await new Promise((r) => setTimeout(r, 15_000))
  a.insert('t', 'One')
  await until('the other hears', () => b.rows.has('t'))
  assert.ok((await w.tell('born')) > born, 'the actor had been put to sleep')
  assert.deepEqual([a.full, b.full, a.messages, b.messages], [1, 1, 3, 3])
})

test('an asynchronous transaction inside another is refused, and nothing of either is kept', async () => {
  const w = await world()
  assert.match((await w.tell('nested')).error, /asynchronous/)
  const { version, rows } = await w.tell('state')
  assert.deepEqual([version, rows], [0, []])
})

/** 2,000 rows in some 5 parts, and a device that has the first of them and asks for no more, while rows it has yet to be sent are written over. */
const stalled = async (limits: object = {}) => {
  const w = await world()
  await w.tell('mode', { limits: { partBytes: 100_000, ...limits } })
  await w.tell('insert', { rows: 2000, size: 100 })
  const a = new Client(w, 'a', 'alice')
  a.stalled = true
  await a.connect()
  await until('it has a part', () => a.messages === 2)
  await w.tell('touch', { from: 1900, rows: 50, values: { title: '日本語と絵文字👩‍💻' } })
  return { w, a }
}

test('a device that asks for no more is closed by the alarm, with what was kept for it, and begins again', async () => {
  const { w, a } = await stalled({ partTimeout: 1500 })
  assert.equal((await w.tell('sizes')).copies.rows, 50)
  await until('it is closed', () => !a.open)
  assert.deepEqual((await w.tell('sizes')).copies, { rows: 0, bytes: 0 })
  a.stalled = false
  await same(w, a)
})

test('asleep while a device is between two parts, the actor still has the rows as they were; stopped, it lets go of them', async () => {
  const { w, a } = await stalled()
  // Copies of what is not of ASCII: they are counted by what they take.
  await w.tell('insert', { from: 5000, rows: 1 })
  await w.tell('touch', { from: 1900, rows: 100, values: { title: 'again' } })
  const born = await w.tell('born')
  const { copies, counted } = await w.tell('sizes')
  assert.deepEqual([copies.rows, counted], [100, copies.bytes])
  await new Promise((r) => setTimeout(r, 15_000))
  a.stalled = false
  a.next()
  await until('it has everything', () => a.rows.size === 2001)
  assert.ok((await w.tell('born')) > born, 'the actor had been put to sleep')
  assert.equal(a.full, 1)
  await same(w, a)
  assert.equal((await w.tell('sizes')).copies.rows, 0)

  a.stalled = true
  a.cursor = null
  await a.connect()
  await w.tell('touch', { from: 1900, rows: 50, values: { title: '三度目' } })
  assert.equal((await w.tell('sizes')).copies.rows, 50)
  await w.tell('stop')
  const after = await w.tell('sizes')
  assert.deepEqual([after.copies, after.counted], [{ rows: 0, bytes: 0 }, 0])
  a.stalled = false
  await same(w, a)
})
