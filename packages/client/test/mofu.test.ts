import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { digest, type Manifest } from '@mofu-sync/definition'
import { Host, until } from '../../durable-objects/test/host.ts'
import { manifest } from '../../durable-objects/test/manifest.ts'
import { copyOf } from '../../server/test/node.ts'
import { mofu, PendingChangesError, type Mofu, type OperationOutcome, type Status } from '../src/index.ts'
import { nodeDatabase } from './node.ts'

// The client as an app has it, with real sockets to a Durable Object in workerd.

const folder = mkdtempSync(`${tmpdir()}/mofu-client-`)
const running: { stop(): Promise<void> | void }[] = []
after(async () => {
  for (const r of running.reverse()) await r.stop()
  rmSync(folder, { recursive: true })
})
let n = 0
const host = async (limits?: object) => {
  const h = new Host(mkdtempSync(`${folder}/h${n++}-`))
  await h.start()
  running.push(h)
  if (limits) await h.tell('mode', { mode: 'well', limits }).catch(() => {})
  return h
}

class App {
  db = new DatabaseSync(':memory:')
  sync!: Mofu
  status: Status[] = []
  outcomes: OperationOutcome[] = []
  pending: string[] = []
  sockets = 0
  messages = 0
  private heard = new Set<() => void>()
  as: string
  host: Host
  constructor(host: Host, as: string) {
    this.host = host
    this.as = as
    this.db.exec(`create table tasks (id text primary key not null, title text not null, state text not null default 'open', votes integer not null default 0, workspace text, draft integer); create table lines (id text primary key not null, room text not null, body text not null, workspace text)`)
    running.push({ stop: () => this.sync?.close() })
  }
  async open(of: Manifest = manifest, deaf = false) {
    this.sync?.close()
    this.sync = await mofu({
      database: { ...nodeDatabase(() => this.db), committed: (l) => (this.heard.add(l), () => void this.heard.delete(l)), alone: (run) => run() },
      tables: { definition: { format: 1, digest: digest(of), manifest: of }, actor: 'workspace' },
      server: 'ws://mofu',
      socket: () => {
        this.sockets++
        const ws = new WebSocket(`ws://${this.host.at}/?as=${this.as}`)
        ws.addEventListener('message', () => this.messages++)
        return ws
      },
    })
    if (!deaf) this.sync.outcomes((o) => this.outcomes.push(o))
    this.sync.pending((p) => (this.pending = p))
    this.one.status((s) => this.status.push(s))
    return this
  }
  get one() {
    return this.sync.actor('one')
  }
  write(query: string, ...params: (string | number)[]) {
    this.db.prepare(query).run(...params)
    for (const l of this.heard) l()
  }
  lines(room = 'a') {
    return this.db.prepare('select l.id from lines l join mofu_rows r on r."table" = \'lines\' and r."key" = quote(l.id) where room = ? order by r.arrival').all(room).map((r) => r.id as string)
  }
  make(id: string, title = id) {
    this.write(`insert into tasks (id, title, workspace) values (?, ?, 'one')`, id, title)
  }
  /** Outcomes the app has not dealt with. */
  get kept() {
    return this.db.prepare('select count(*) as n from mofu_outcomes').get()!.n as number
  }
  get now() {
    return this.status.at(-1)
  }
  get rows() {
    return this.db.prepare('select id, title, state, votes from tasks order by id').all().map((r) => ({ ...r }))
  }
  synced = () => until(`${this.as} is synced`, () => this.now === 'synced')
}

test('what is written away from the server is sent on connecting, and reaches the others', async () => {
  const h = await host()
  const [a, b] = [await new App(h, 'alice').open(), await new App(h, 'bob').open()]
  a.make('t1')
  a.write(`update tasks set votes = votes + 1`)
  await until('it is pending', () => a.pending.length === 1)
  assert.deepEqual([a.now, a.sockets], ['offline', 0])
  await b.one.connect()
  await b.synced()
  await a.one.connect()
  await a.one.waitForPendingWrites()
  await until('it reaches the other', () => b.rows.length === 1)
  b.write(`update tasks set votes = votes + 2, title = 'theirs'`)
  await b.one.waitForPendingWrites()
  await until('it comes back', () => a.rows[0]!.votes === 3)
  assert.deepEqual(a.rows, (await h.tell('state')).rows)
  await a.synced()
  assert.deepEqual([a.pending, b.pending, a.outcomes, b.outcomes], [[], [], [], []])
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
  await until('it is told', () => b.outcomes.length === 1)
  const [{ id, ...told }] = b.outcomes as [OperationOutcome]
  assert.deepEqual(told, { actor: 'one', table: 'tasks', key: { id: 't' }, change: 'update', values: { state: 'doing' }, outcome: { kind: 'rejected', reason: 'changed meanwhile' } })
  await until('it is kept no longer', () => b.kept === 0)
})

test('letting go removes the rows, and fails where something was not answered unless it is discarded', async () => {
  const h = await host()
  const a = await new App(h, 'alice').open()
  a.make('t')
  await a.one.connect()
  await a.one.waitForPendingWrites()
  await a.one.disconnect()
  a.make('u')
  await assert.rejects(a.one.letGo(), PendingChangesError)
  assert.equal(a.rows.length, 2)
  await a.one.letGo({ discard: true })
  await until('it is told', () => a.outcomes.length === 1)
  assert.deepEqual([a.rows, a.outcomes.map((o) => [o.change, o.values, o.outcome])], [[], [['insert', { id: 'u', title: 'u', state: 'open', votes: 0 }, { kind: 'reset' }]]])
  await until('nothing is pending', () => a.pending.length === 0)
  await a.one.connect()
  await until('the rows are back', () => a.rows.length === 1)
})

test('a database set back is found, stops, and goes on as a new client', async () => {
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
  await until('it is found', () => a.now === 'clientUnconfirmed')
  assert.equal((await h.tell('state')).rows[0].votes, 1)
  await a.sync.startAsNewClient()
  await a.synced()
  assert.deepEqual([a.rows[0]!.votes, a.outcomes.map((o) => o.outcome.kind)], [1, ['removed']])
})

test('a write heard of just as the outbox has been looked at is sent', async () => {
  const h = await host()
  const a = await new App(h, 'alice').open()
  a.make('t')
  await a.one.connect()
  await a.synced()
  const { device } = a.sync
  const pending = device.pending.bind(device)
  for (let gap = 0; gap < 20; gap++) {
    await until('all is sent', () => a.pending.length === 0)
    await new Promise((r) => setTimeout(r, 5))
    // So many microtasks after the outbox was found empty, and once.
    device.pending = async () => {
      const found = await pending()
      device.pending = pending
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

test('a wait can be given up, and an app opened again goes on with what it had not sent', async () => {
  const h = await host()
  const a = await new App(h, 'alice').open()
  a.make('t')
  await assert.rejects(a.one.waitForPendingWrites({ signal: AbortSignal.timeout(20) }), { name: 'TimeoutError' })
  await a.open()
  await until('it is still pending', () => a.pending.length === 1)
  await a.one.connect()
  await a.one.waitForPendingWrites()
  assert.equal((await h.tell('state')).rows.length, 1)
})

const numbered = (room: string, from: number, to: number) => Array.from({ length: to - from }, (_, i) => `${room}${from + i}`)

test('a room is taken by the page: the newest, what is said from then on, older ones, one by its key, and then it is let go of', async () => {
  const h = await host({ pageSize: { lines: 10 } })
  for (const room of ['a', 'b']) await h.tell('lines', { room, rows: 35 })
  const a = await new App(h, 'alice').open()
  const room = a.one.partition('lines', 'a')
  await a.one.connect()
  await a.synced()
  assert.deepEqual([a.lines(), a.lines('b')], [[], []], 'nothing is sent of a paged table that is not asked for')
  // The lines of a came first, at the versions 1 to 35.
  assert.deepEqual(await room.want(), { after: 25, through: null })
  assert.deepEqual(a.lines(), numbered('a', 25, 35))
  await h.tell('lines', { room: 'a', from: 35, rows: 1 })
  await h.tell('lines', { room: 'b', from: 35, rows: 1 })
  await until('what is said arrives', () => a.lines().length === 11)
  await a.one.fetch('lines', [{ id: 'a3' }, { id: 'b5' }, { id: 'nothing' }])
  await h.tell('edit', { key: ['a3'], values: { body: 'edited' } })
  await until('it is kept current', () => a.db.prepare(`select body from lines where id = 'a3'`).get()!.body === 'edited')
  assert.deepEqual([a.lines().length, a.lines('b')], [12, ['b5']])
  // Both want what is before what is held now, and that is one page.
  assert.deepEqual(await Promise.all([room.older(), room.older()]), Array(2).fill({ after: 15, through: null }))
  assert.deepEqual(a.lines(), ['a3', ...numbered('a', 15, 36)])
  assert.deepEqual([await room.older(), await room.older(), await room.older()], [5, 0, 0].map((after) => ({ after, through: null })))
  assert.deepEqual(a.lines(), numbered('a', 0, 36))
  // What was written is sent, though the room is let go of at once.
  a.write(`update lines set body = 'mine' where id = 'a1'`)
  await room.letGo()
  assert.deepEqual([a.lines(), a.lines('b')], [[], ['b5']])
  await a.one.waitForPendingWrites()
  await a.one.fetch('lines', [{ id: 'a1' }])
  assert.equal(a.db.prepare(`select body from lines where id = 'a1'`).get()!.body, 'mine')
  assert.throws(() => a.one.partition('tasks', 'x'), /held whole/)
  assert.throws(() => a.one.partition('lines'), /say which/)
})

test('what is wanted without a connection waits for one, over an app opened again, and letting go ends the wait', async () => {
  const h = await host({ pageSize: { lines: 10 } })
  for (const room of ['a', 'b']) await h.tell('lines', { room, rows: 35 })
  const a = await new App(h, 'alice').open()
  const [left, kept] = [a.one.partition('lines', 'b'), a.one.partition('lines', 'a')]
  const [first, second] = [left.want(), kept.want()]
  await left.letGo()
  assert.equal(await first, undefined)
  await a.one.connect()
  await second
  assert.deepEqual([a.lines().length, a.lines('b').length], [10, 0])
  await a.one.disconnect()
  void kept.older()
  await until('it is written down', () => a.db.prepare('select places from mofu_partitions').get()!.places !== '[]')
  await a.open()
  await a.one.connect()
  await until('it has come', () => a.lines().length === 20)
})

test('a place far back is read both ways until it meets the newest, and the app is told what is held meanwhile', async () => {
  const h = await host({ pageSize: { lines: 10 } })
  await h.tell('lines', { room: 'a', rows: 60 })
  const a = await new App(h, 'alice').open()
  await a.one.connect()
  const room = a.one.partition('lines', 'a')
  const held: unknown[] = []
  const stop = room.ranges((ranges) => held.push(ranges.map(({ after, through }) => [after, through])))
  const there = (await room.around(20))!
  assert.deepEqual(there, { after: 10, through: 30 })
  assert.deepEqual(a.lines(), [...numbered('a', 10, 30), ...numbered('a', 50, 60)])
  // A range is named by the app as it was told it, and reads on from there.
  assert.deepEqual(await room.older(there), { after: 0, through: 30 })
  assert.deepEqual(await room.newer(there), { after: 0, through: 40 })
  assert.deepEqual(await room.newer({ after: 0, through: 40 }), { after: 0, through: null })
  assert.deepEqual(a.lines(), numbered('a', 0, 60))
  assert.deepEqual([held[0], held.at(-1)], [[], [[0, null]]])
  assert.ok(held.some((r) => JSON.stringify(r) === '[[10,30],[50,null]]'), JSON.stringify(held))
  stop()
  const { length } = held
  await room.letGo()
  assert.deepEqual([await room.older(), held.length], [undefined, length])
})

test('the server is killed again and again, and writes between its parts, while a device scrolls back to the first line', async () => {
  const h = await host({ partBytes: 2000, pageSize: { lines: 10 } })
  await h.tell('insert', { rows: 100, size: 100 })
  await h.tell('lines', { room: 'a', rows: 200, size: 50 })
  const a = await new App(h, 'alice').open()
  await a.one.connect()
  const room = a.one.partition('lines', 'a')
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
    for (let held = await room.want(); held!.after > 0; pages++) held = await room.older()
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
  assert.deepEqual([b.kept, b.outcomes], [1, []])
  // Closed before anyone listened; and then as the one who listens has not ended.
  await b.open(manifest, true)
  const heard: unknown[] = []
  let begun = () => {}
  const waits = new Promise<void>((done) => (begun = done))
  b.sync.outcomes((o) => (heard.push(o.values), begun(), new Promise(() => {})))
  await waits
  assert.equal(b.kept, 1)
  await b.open(manifest, true)
  // One that fails is not told again by itself, and another who listens is.
  const said = console.error
  let errors = 0
  console.error = () => errors++
  const stop = b.sync.outcomes((o) => (heard.push(o.values), Promise.reject(new Error('the disk is full'))))
  await until('it failed', () => errors === 1)
  b.write(`update tasks set draft = 1`)
  await new Promise((r) => setTimeout(r, 20))
  console.error = said
  stop()
  assert.deepEqual([b.kept, heard.length], [1, 2])
  // One who leaves before it is told leaves it to the next.
  b.sync.outcomes((o) => heard.push(o.values))()
  await new Promise((r) => setTimeout(r, 20))
  assert.deepEqual([b.kept, heard.length], [1, 2])
  b.sync.outcomes((o) => heard.push(o.values))
  await until('it is dealt with', () => b.kept === 0)
  assert.deepEqual(heard, Array(3).fill({ state: 'doing' }))
  await b.open()
  await new Promise((r) => setTimeout(r, 20))
  assert.deepEqual(b.outcomes, [])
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
  await until('it is told once', () => b.outcomes.length === 1 && b.kept === 0)
  assert.deepEqual([b.outcomes[0]!.outcome.kind, b.rows[0]!.state], ['rejected', 'done'])
})

test('what was written to a table the next build no longer syncs is handed back as it was', async () => {
  const h = await host()
  const a = await new App(h, 'alice').open()
  await a.one.connect()
  await a.synced()
  await a.one.disconnect()
  a.write(`insert into lines values ('l', 'a', 'written away', 'one')`)
  await a.open({ ...manifest, tables: manifest.tables.filter((t) => t.name !== 'lines') })
  await until('it is told', () => a.outcomes.length === 1)
  const [{ id, ...told }] = a.outcomes as [OperationOutcome]
  assert.deepEqual(told, { actor: 'one', table: 'lines', key: { id: 'l' }, change: 'insert', values: { id: 'l', room: 'a', body: 'written away' }, outcome: { kind: 'reset' } })
})
