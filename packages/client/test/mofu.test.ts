import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { manifest } from '../../durable-objects/test/manifest.ts'
import { copyOf } from '../../server/test/node.ts'
import { until } from '../../durable-objects/test/host.ts'
import { PendingChangesError } from '../src/index.ts'
import { App, host, lines, stopAll, tasks, type Failed } from './app.ts'

// The client as an app has it, with real sockets to a Durable Object in workerd.

after(stopAll)

test('what is written away from the server is sent on connecting, and reaches the others', async () => {
  const h = await host()
  const [a, b] = [await new App(h, 'alice').open(), await new App(h, 'bob').open()]
  a.away = true
  a.make('t1')
  a.write(`update tasks set votes = votes + 1`)
  await until('it is pending', () => a.pending.length === 1)
  await until('it is offline', () => a.now === 'offline')
  assert.equal(a.sockets, 0)
  await b.one.connect()
  await b.synced()
  await a.one.connect()
  await a.one.waitForPendingWrites()
  assert.deepEqual(a.pending, [], 'the acknowledgement is visible when the wait completes')
  await until('it reaches the other', () => b.rows.length === 1)
  b.write(`update tasks set votes = votes + 2, title = 'theirs'`)
  await b.one.waitForPendingWrites()
  await until('it comes back', () => a.rows[0]!.votes === 3)
  assert.deepEqual(a.rows, (await h.tell('state')).rows)
  await a.synced()
  assert.deepEqual([a.pending, b.pending, a.failed, b.failed], [[], [], [], []])
})

test('the server is killed again and again while both write: each write is applied once', async () => {
  const h = await host()
  const [a, b] = [await new App(h, 'alice').open(), await new App(h, 'bob').open()]
  a.make('t')
  for (const x of [a, b]) await x.one.connect()
  await until('both have it', () => b.rows.length === 1)
  let votes = 0
  for (let round = 0; round < 5; round++) {
    for (let i = 0; i < 20; i++) {
      for (const x of [a, b]) x.write('update tasks set votes = votes + 1'), votes++
      await new Promise((r) => setTimeout(r, Math.random() * 4))
    }
    await h.stop()
    for (const x of [a, b]) x.write('update tasks set votes = votes + 1'), votes++
    await h.start()
  }
  // Without waiting out how long each would wait before it tries again.
  for (const x of [a, b]) await x.one.disconnect(), await x.one.connect()
  for (const x of [a, b]) await x.one.waitForPendingWrites({ signal: AbortSignal.timeout(20_000) })
  await until('both see every vote', () => a.rows[0]!.votes === votes && b.rows[0]!.votes === votes)
  assert.equal((await h.tell('state')).rows[0].votes, votes)
})

test('what is written while the first view is still coming in parts is kept and sent', async () => {
  const h = await host({ partBytes: 3000 })
  await h.tell('insert', { rows: 2000, size: 100 })
  const a = await new App(h, 'alice').open()
  await a.one.connect()
  await until('parts are coming', () => a.messages > 5)
  assert.equal(a.rows.length, 0, 'nothing is shown of a view that is not whole')
  a.make('mine')
  // The server's writes put a second difference behind the first.
  const writing = (async () => {
    for (let i = 0; i < 20; i++) await h.tell('touch', { from: i * 100, rows: 100, values: { title: `second ${i}`.padEnd(100, 'z') } })
  })()
  await a.one.waitForPendingWrites({ signal: AbortSignal.timeout(20_000) })
  await writing
  await until('all is here', () => a.rows.filter((r) => String(r.title).startsWith('second')).length === 2000)
  await a.synced()
  assert.deepEqual(a.rows, (await h.tell('state')).rows)
  assert.equal((await h.tell('sizes')).copies.rows, 0)
})

test('a write the server refuses is told with its reason, and the row is as the server has it', async () => {
  const h = await host()
  const [a, b] = [await new App(h, 'alice').open(), await new App(h, 'bob').open()]
  a.make('t')
  for (const x of [a, b]) await x.one.connect()
  await until('both have it', () => b.rows.length === 1)
  await a.synced()
  await b.one.disconnect()
  a.write(`update tasks set state = 'done'`)
  await a.one.waitForPendingWrites()
  b.write(`update tasks set state = 'doing'`)
  assert.equal(b.rows[0]!.state, 'doing')
  await b.one.connect()
  await b.one.waitForPendingWrites()
  assert.equal(b.rows[0]!.state, 'done')
  await until('it is told', () => b.failed.length === 1)
  const [{ id, ...told }] = b.failed as [Failed]
  assert.deepEqual(told, { actor: { kind: 'workspace', id: 'one' }, table: 'tasks', key: { id: 't' }, change: 'update', values: { state: 'doing' }, failure: { kind: 'rejected', reason: 'changed meanwhile' } })
  await until('it is kept no longer', () => b.kept === 0)
})

test('removed from the device, the rows are gone, and it fails where something was not answered unless it is discarded', async () => {
  const h = await host()
  const a = await new App(h, 'alice').open()
  a.make('t')
  await a.one.connect()
  await a.one.waitForPendingWrites()
  await a.one.disconnect()
  a.make('u')
  await assert.rejects(a.actor.removeFromDevice(), PendingChangesError)
  assert.equal(a.rows.length, 2)
  await a.actor.removeFromDevice({ discardChanges: true })
  await until('it is told', () => a.failed.length === 1)
  assert.deepEqual([a.rows, a.failed.map((o) => [o.change, o.values, o.failure])], [[], [['insert', { id: 'u', title: 'u', state: 'open', votes: 0, workspace: 'one' }, { kind: 'notSent' }]]])
  await until('nothing is pending', () => a.pending.length === 0)
  a.actor.retry()
  await a.one.connect()
  await until('the rows are back', () => a.rows.length === 1)
})

test('a database set back is found, and goes on as a new client', async () => {
  const h = await host()
  const a = await new App(h, 'alice').open()
  a.make('t')
  await a.one.connect()
  await a.one.waitForPendingWrites()
  const earlier = copyOf(a.db)
  a.write('update tasks set votes = votes + 1')
  await a.one.waitForPendingWrites()
  a.sync.close()
  a.db = earlier
  await a.open()
  a.write('update tasks set votes = votes + 5')
  await a.one.connect()
  await until('it is found, and told', () => a.failed.length === 1)
  assert.equal((await h.tell('state')).rows[0].votes, 1)
  await a.synced()
  assert.deepEqual([a.rows[0]!.votes, a.failed.map((o) => o.failure.kind)], [1, ['unknown']])
})

test('a write heard of just as the outbox has been looked at is sent', async () => {
  const h = await host()
  const a = await new App(h, 'alice').open()
  a.make('t')
  await a.one.connect()
  await a.synced()
  const { device } = a.sync
  const pending = device.queues.bind(device)
  for (let gap = 0; gap < 20; gap++) {
    await until('all is sent', () => a.pending.length === 0)
    await new Promise((r) => setTimeout(r, 5))
    // So many microtasks after the outbox was found empty, and once.
    device.queues = async () => {
      const found = await pending()
      device.queues = pending
      void (async () => {
        for (let i = 0; i < gap; i++) await null
        a.write('update tasks set votes = votes + 1')
      })()
      return found
    }
    a.write('update tasks set draft = 1')
    await until(`what was written ${gap} after is sent`, () => a.rows[0]!.votes === gap + 1 && a.db.prepare('select 1 from mofu_outbox').all().length === 0, 2000)
  }
})

test('closing an account cancels receipts and page waits, even if the login resolves later', async () => {
  const a = new App(await host(), 'alice')
  const login = Promise.withResolvers<string>()
  const started = Promise.withResolvers<void>()
  a.token = async () => {
    started.resolve()
    return login.promise
  }
  await a.open()
  a.make('pending')
  await started.promise
  const waiting = [
    a.actor.waitForPendingWrites(),
    a.actor.partition(lines, 'room').loadNewest(),
    a.actor.sync(),
  ].map((work) => assert.rejects(work, { name: 'AbortError' }))
  await new Promise((done) => setImmediate(done))
  a.sync.close()
  await Promise.all(waiting)
  login.resolve('previous-login')
  await new Promise((done) => setImmediate(done))
  assert.equal(a.sockets, 0)
  assert.deepEqual(a.pending, ['one'])
})

test('a wait can be given up, and an app opened again goes on with what it had not sent', async () => {
  const h = await host()
  const a = await new App(h, 'alice').open()
  a.away = true
  a.make('t')
  await assert.rejects(a.one.waitForPendingWrites({ signal: AbortSignal.timeout(20) }), { name: 'TimeoutError' })
  await a.open()
  await until('it is still pending', () => a.pending.length === 1)
  await a.one.connect()
  await a.one.waitForPendingWrites()
  assert.equal((await h.tell('state')).rows.length, 1)
})

/** What the device says it has of the room a, the newest last. */
test('a connection that is there is asked and answers, and one gone without a word is given up after two beats and made again', async () => {
  const h = await host()
  const a = new App(h, 'alice')
  a.beat = 25
  await a.open()
  await a.one.connect()
  await a.synced()
  // Many beats, each answered by the host: it is the same connection, and nothing but the answers was heard on it.
  const heard = a.messages
  await new Promise((r) => setTimeout(r, 400))
  assert.deepEqual([a.sockets, a.now], [1, 'synced'])
  assert.ok(a.messages - heard >= 8, `${a.messages - heard} answers`)
  // The network swallows what is said, and says nothing of it.
  a.lost = true
  await until('it is given up, and tried again', () => a.sockets > 1)
  await a.synced()
  a.make('t1')
  await a.one.waitForPendingWrites()
  assert.equal((await h.tell('state')).rows.length, 1)
})

const held = (a: App) => a.sync.device.ranges({ actor: 'workspace/one', table: 'lines', partition: 'a' })
const numbered = (room: string, from: number, to: number) => Array.from({ length: to - from }, (_, i) => `${room}${from + i}`)

test('a room is taken by the page: the newest, what is said from then on, older ones, one by its key, and a write to one', async () => {
  const h = await host({ pageSize: { lines: 10 } })
  for (const room of ['a', 'b']) await h.tell('lines', { room, rows: 35 })
  const a = await new App(h, 'alice').open()
  const room = a.one.partition(lines, 'a')
  await a.one.connect()
  await a.synced()
  assert.deepEqual([a.lines(), a.lines('b')], [[], []], 'nothing is sent of a paged table that is not asked for')
  // The lines of a came first, at the versions 1 to 35.
  const release = room.hold()
  await room.loadNewest()
  assert.deepEqual(await held(a), [[25, null]])
  assert.deepEqual(a.lines(), numbered('a', 25, 35))
  await h.tell('lines', { room: 'a', from: 35, rows: 1 })
  await h.tell('lines', { room: 'b', from: 35, rows: 1 })
  await until('what is said arrives', () => a.lines().length === 11)
  await a.one.loadRows(lines, [{ id: 'a3' }, { id: 'b5' }, { id: 'nothing' }])
  await h.tell('edit', { key: ['a3'], values: { body: 'edited' } })
  await until('it is kept current', () => a.db.prepare(`select body from lines where id = 'a3'`).get()!.body === 'edited')
  assert.deepEqual([a.lines().length, a.lines('b')], [12, ['b5']])
  // Both want what is before what is held now, and that is one page.
  await Promise.all([room.loadOlder(), room.loadOlder()])
  // The one fetched by its key is a range of its own, until what is between has come.
  assert.deepEqual(await held(a), [[3, 4], [15, null]])
  assert.deepEqual(a.lines(), ['a3', ...numbered('a', 15, 36)])
  for (const after of [5, 0, 0]) await room.loadOlder(), assert.deepEqual((await held(a)).at(-1), [after, null])
  assert.deepEqual(a.lines(), numbered('a', 0, 36))
  // What was written is sent, though the room is let go of at once; and what is here stays.
  a.write(`update lines set body = 'mine' where id = 'a1'`)
  release()
  await a.one.waitForPendingWrites()
  assert.deepEqual([a.lines().length, a.db.prepare(`select body from lines where id = 'a1'`).get()!.body], [36, 'mine'])
  assert.throws(() => a.one.partition(tasks, 'x'), /held whole/)
  assert.throws(() => a.one.partition(lines), /say which/)
})

test('what is loaded without a connection waits for one, and what was asked for goes on in an app opened again once the room is held', async () => {
  const h = await host({ pageSize: { lines: 10 } })
  for (const room of ['a', 'b']) await h.tell('lines', { room, rows: 35 })
  const a = await new App(h, 'alice').open()
  a.away = true
  const [left, kept] = [a.one.partition(lines, 'b'), a.one.partition(lines, 'a')]
  const leaves = new AbortController()
  const [first, second] = [left.loadNewest({ signal: leaves.signal }), kept.loadNewest()]
  leaves.abort(new Error('left'))
  await assert.rejects(first, /left/)
  await a.one.connect()
  await second
  assert.deepEqual([a.lines().length, a.lines('b').length], [10, 0])
  await a.one.disconnect()
  const stopped = assert.rejects(kept.loadOlder(), { name: 'AbortError' })
  await until('it is written down', () => a.db.prepare(`select places from mofu_partitions where "partition" = '"a"'`).get()!.places !== '[]')
  await a.open()
  await stopped
  a.one.partition(lines, 'a').hold()
  await a.one.connect()
  await until('it has come', () => a.lines().length === 20)
})

test('a place far back is read both ways until it meets the newest, and the app is told what is held meanwhile', async () => {
  const h = await host({ pageSize: { lines: 10 } })
  await h.tell('lines', { room: 'a', rows: 60 })
  const a = await new App(h, 'alice').open()
  await a.one.connect()
  const room = a.one.partition(lines, 'a')
  const told: unknown[] = []
  const stop = room.ranges.subscribe(() => told.push(room.ranges.current.map(({ after, through }) => [after, through])))
  await room.loadAround(20)
  assert.deepEqual(await held(a), [[10, 30], [50, null]])
  assert.deepEqual(a.lines(), [...numbered('a', 10, 30), ...numbered('a', 50, 60)])
  // A range is named by the app as it was told it, and reads on from there.
  const there = { after: 10, through: 30, hasOlder: true, hasNewer: true }
  await room.loadOlder({ range: there })
  assert.deepEqual(await held(a), [[0, 30], [50, null]])
  await room.loadNewer(there)
  assert.deepEqual(await held(a), [[0, 40], [50, null]])
  await room.loadNewer({ ...there, after: 0, through: 40 })
  assert.deepEqual(a.lines(), numbered('a', 0, 60))
  await until('it is told of the whole', () => JSON.stringify(told.at(-1)) === '[[0,null]]')
  assert.ok(told.some((r) => JSON.stringify(r) === '[[10,30],[50,null]]'), JSON.stringify(told))
  stop()
})

test('the server is killed again and again, and writes between its parts, while a device scrolls back to the first line', async () => {
  const h = await host({ partBytes: 2000, pageSize: { lines: 10 } })
  await h.tell('insert', { rows: 100, size: 100 })
  await h.tell('lines', { room: 'a', rows: 200, size: 50 })
  const a = await new App(h, 'alice').open()
  await a.one.connect()
  const room = a.one.partition(lines, 'a')
  let pages = 1
  let over = false
  let said = 200
  const trouble = (async () => {
    for (let round = 0, killed = 0; !over; round++) {
      await h.tell('touch', { from: 0, rows: 100, values: { title: `${round}`.padEnd(100, 'y') } })
      await h.tell('lines', { room: 'a', from: said++, rows: 1 })
      // By what the device has got, and not by the clock: killed sooner than it can catch up, it would only wait longer each time.
      if (pages >= killed + 4) (killed = pages), await h.stop(), await h.start()
    }
  })()
  try {
    for (await room.loadNewest(); (await held(a)).at(-1)![0] > 0; pages++) await room.loadOlder()
  } finally {
    over = true
    await trouble
  }
  await until('every line is here', () => a.lines().length === said)
  assert.deepEqual(a.lines(), numbered('a', 0, said))
  assert.ok(pages >= 20, `${pages} pages`)
  await until('it is synced', () => a.now === 'synced', 40_000)
  assert.deepEqual(a.rows, (await h.tell('state')).rows)
})

/** A device whose edit of a task the server has refused, and nobody has been told. */
const refused = async () => {
  const h = await host()
  const [a, b] = [await new App(h, 'alice').open(), await new App(h, 'bob').open(manifest, true)]
  a.make('t')
  for (const x of [a, b]) await x.one.connect()
  await until('both have it', () => b.rows.length === 1)
  await a.synced()
  await b.one.disconnect()
  a.write(`update tasks set state = 'done'`)
  await a.one.waitForPendingWrites()
  b.write(`update tasks set state = 'doing'`)
  return b
}

test('what was refused is kept with what was written until the app has dealt with it, whenever it is closed', async () => {
  const b = await refused()
  await b.one.connect()
  await b.one.waitForPendingWrites()
  assert.deepEqual([b.kept, b.failed], [1, []])
  // Closed before anyone listened; and then as the one who listens has not ended.
  await b.open(manifest, true)
  const heard: unknown[] = []
  let begun = () => {}
  const waits = new Promise<void>((done) => (begun = done))
  // What it writes is in the transaction that forgets the change: closed before the end, neither has happened.
  let close = (_: Error) => {}
  const said = console.error
  let errors = 0
  console.error = () => errors++
  b.sync.onFailedChange((o: any, tx: any) => (heard.push(o.values), tx.exec(`update tasks set draft = 7`), begun(), new Promise((_, no) => (close = no))))
  await waits
  const opened = b.open(manifest, true)
  close(new Error('the tab is closed'))
  await opened
  await until('it failed', () => errors === 1)
  assert.deepEqual([b.kept, b.db.prepare('select draft from tasks').get()!.draft], [1, null])
  // One that fails is not told again by itself, and another who listens is.
  const stop = b.sync.onFailedChange((o: any) => (heard.push(o.values), Promise.reject(new Error('the disk is full'))))
  await until('it failed', () => errors === 2)
  b.write(`update tasks set draft = 1`)
  await new Promise((r) => setTimeout(r, 20))
  console.error = said
  stop()
  assert.deepEqual([b.kept, heard.length], [1, 2])
  // One who leaves before it is told leaves it to the next.
  b.sync.onFailedChange((o: any) => heard.push(o.values))()
  await new Promise((r) => setTimeout(r, 20))
  assert.deepEqual([b.kept, heard.length], [1, 2])
  b.sync.onFailedChange((o: any, tx: any) => (heard.push(o.values), tx.exec(`update tasks set draft = 8`)))
  await until('it is dealt with', () => b.kept === 0)
  assert.deepEqual([heard, b.db.prepare('select draft from tasks').get()!.draft], [Array(3).fill({ state: 'doing' }), 8])
  await b.open()
  await new Promise((r) => setTimeout(r, 20))
  assert.deepEqual(b.failed, [])
})

test('one who stops listening while the telling waits for another transaction leaves the change to the next', async () => {
  const b = await refused()
  await b.one.connect()
  await b.one.waitForPendingWrites()
  assert.equal(b.kept, 1)
  // The telling reads what is kept, and its transaction then waits behind the app's own, in which the listener leaves.
  const heard: unknown[] = []
  const stop = b.sync.onFailedChange((o: any) => heard.push(o.values))
  await b.actor.atomic(async () => {
    await new Promise((done) => setTimeout(done, 20))
    stop()
  })
  await new Promise((done) => setTimeout(done, 20))
  assert.deepEqual([b.kept, heard], [1, []])
  b.sync.onFailedChange((o: any) => heard.push(o.values))
  await until('it is dealt with', () => b.kept === 0)
  assert.deepEqual(heard, [{ state: 'doing' }])
})

test('the app\'s part of a transaction that is long is said once, and one that ends in time is not', async () => {
  const b = await refused()
  b.slow = 30
  await b.open(manifest, true)
  await b.one.connect()
  await b.one.waitForPendingWrites()
  const said = console.warn
  const warned: string[] = []
  console.warn = (what: string) => void warned.push(what)
  try {
    await b.actor.atomic(async () => {})
    await b.actor.atomic(() => new Promise((done) => setTimeout(done, 80)))
    assert.deepEqual(warned.map((w) => w.slice(0, 20)), ['mofu: atomic() has h'])
    b.sync.onFailedChange(() => new Promise((done) => setTimeout(done, 80)))
    await until('it is dealt with', () => b.kept === 0)
    assert.match(warned[1]!, /^mofu: A listener of onFailedChange has held the database for 0\.03 s/)
    assert.equal(warned.length, 2)
  } finally {
    console.warn = said
  }
})

test('an operation is in the outbox or its outcome is kept: never both, and never neither', async () => {
  const b = await refused()
  b.db.exec(`create trigger cut before insert on mofu_outcomes begin select raise(abort, 'the power is cut'); end`)
  const said = console.error
  let errors = 0
  console.error = () => errors++
  await b.one.connect()
  await until('it could not be taken in', () => errors > 0)
  await b.one.disconnect()
  console.error = said
  assert.deepEqual([b.kept, b.db.prepare('select count(*) as n from mofu_outbox').get()!.n, b.rows[0]!.state], [0, 1, 'doing'])
  b.db.exec('drop trigger cut')
  await b.open()
  await b.one.connect()
  await until('it is told once', () => b.failed.length === 1 && b.kept === 0)
  assert.deepEqual([b.failed[0]!.failure.kind, b.rows[0]!.state], ['rejected', 'done'])
})

test('what was written to a table the next build no longer syncs is handed back as it was', async () => {
  const h = await host()
  const a = await new App(h, 'alice').open()
  await a.one.connect()
  await a.synced()
  await a.one.disconnect()
  a.write(`insert into lines values ('l', 'a', 'written away', 'one')`)
  await a.open({ ...manifest, tables: manifest.tables.filter((t) => t.name !== 'lines' && t.parent?.table !== 'lines') })
  await until('it is told', () => a.failed.length === 1)
  const [{ id, ...told }] = a.failed as [Failed]
  assert.deepEqual(told, { actor: { kind: 'workspace', id: 'one' }, table: 'lines', key: { id: 'l' }, change: 'insert', values: { id: 'l', room: 'a', body: 'written away', workspace: 'one' }, failure: { kind: 'notSent' } })
})

test('what is relayed is small: the app is told as it says more, and nothing is sent', async () => {
  const a = await new App(await host(), 'alice').open()
  assert.throws(() => a.actor.presence().set({ note: 'x'.repeat(4_000) }), RangeError)
  assert.throws(() => a.actor.broadcast().send('x'.repeat(4_000)), RangeError)
  a.actor.broadcast().send('x'.repeat(3_000))
})
