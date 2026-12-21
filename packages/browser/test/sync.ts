import { mofu, type Connection } from '@mofu-sync/client'
import { digest, type Definition } from '@mofu-sync/definition'
import { Session, withSessions } from '../../orm/src/index.ts'
import { migrate } from '../../orm/src/migrate.ts'
import { manifest } from '../../durable-objects/test/manifest.ts'
import { lines, tasks, schema } from '../../client/test/tables.ts'
import { browser } from '../src/index.ts'

// What only a browser has: SQLite in a worker, several tabs of one file, locks, and queries that run again by themselves.
// `pnpm test`, or `pnpm open` to look at it in a browser. Each visit is of new files; the server is one for as long as it runs.

const workspace: Definition = { format: 1, digest: digest(manifest), manifest }
const out = document.querySelector('#out')!
const say = (line: string) => (out.textContent += `\n${line}`)
const params = new URLSearchParams(location.search)
const visit = params.get('visit') ?? crypto.randomUUID().slice(0, 8)
const tell = (what: string, about: object = {}) =>
  fetch(`/do/${what}`, { method: 'POST', body: JSON.stringify(about) }).then((r) => r.json())
const is = (found: unknown, wanted: unknown, what: string) => {
  if (JSON.stringify(found) !== JSON.stringify(wanted))
    throw new Error(`${what}: ${JSON.stringify(found)}, not ${JSON.stringify(wanted)}`)
}
const until = async (what: string, test: () => boolean | Promise<boolean>) => {
  for (const end = Date.now() + 20_000; !(await test()); await new Promise((r) => setTimeout(r, 10)))
    if (Date.now() > end) throw new Error(`it was waited for in vain: ${what}`)
}

/** As if the tab were closed: for tests alone. */
const close = (sync: object) => (sync as { close(): void }).close()

/** A tab with a file open. */
async function tab(file: string, as: string, token?: () => Promise<string | null>) {
  const database = browser(file === ':memory:' ? file : `${visit}-${file}.sqlite3`)
  const db = new Session(
    (query, args) => database.transaction(sql => sql(query, args)),
    (tables, changed) => database.observe!(tables, changed),
  )
  await db.sql("create table if not exists tasks (id text primary key not null, title text not null, state text not null default 'open', votes integer not null default 0, workspace text)")
  await db.sql("create table if not exists lines (id text primary key not null, room text not null, body text not null, workspace text)")
  await db.sql("create table if not exists marks (line text not null, who text not null, workspace text, primary key (line, who))")
  await db.sql("create table if not exists kept (id text primary key not null, state text)")
  let ws: WebSocket | undefined
  let away = false
  const sync = await mofu(
    {
      identity: as,
      realtime: true,
      database: withSessions(database),
      schema,
      definitions: [workspace],
      server: '/sync',
      ...(token && { token }),
    },
    {
      timing: { linger: 300, look: 500 },
      socket: (url, protocols) => {
        if (away) throw new Error('no network')
        // With a token the address says nobody: who asks is what the token says.
        return (ws = new WebSocket(protocols ? url : `${url}?as=${as}`, protocols))
      },
    },
  )
  const one = sync.actor(workspace, 'one')
  const network = (on: boolean) => {
    away = !on
    if (on) return dispatchEvent(new Event('online'))
    ws?.close()
    // At once, and not when the other end has answered.
    ws?.dispatchEvent(new CloseEvent('close'))
  }
  const it = {
    database,
    db,
    sync,
    one,
    network,
    status: one.connection.current as Connection,
    rows: async () => db.sql("select id, title, votes from tasks order by id"),
  }
  one.connection.subscribe(() => (it.status = one.connection.current))
  return it
}

/** A page of its own in a frame, that holds a room until it is taken away: nothing in it is told, as when a tab is killed. */
const frame = async (file: string, room: string) => {
  const f = document.createElement('iframe')
  f.src = `sync.html?visit=${visit}&file=${file}&room=${room}`
  document.body.append(f)
  await new Promise((r) =>
    addEventListener('message', function on(e) {
      if (e.data === `${file} ${room}`) (removeEventListener('message', on), r(0))
    }),
  )
  return () => f.remove()
}
const locks = async (file: string) =>
  (await navigator.locks.query()).held!.filter((l) => l.name!.includes(`${visit}-${file}.sqlite3":hold:`)).length

const tests: Record<string, () => Promise<string | void>> = {
  async 'close drains running and queued transactions before releasing a browser file'() {
    const databasePath = `${visit}-closing.sqlite3`
    const database = browser(databasePath)
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const first = database.transaction(async (sql) => {
      await sql('CREATE TABLE notes (title TEXT NOT NULL)')
      entered.resolve()
      await resume.promise
      await sql("INSERT INTO notes VALUES ('Coffee')")
    })
    await entered.promise
    const queued = database.transaction((sql) => sql("INSERT INTO notes VALUES ('Tea')"))
    const closing = database.close()
    is(closing === database.close(), true, 'repeated close waits for the same worker')
    resume.resolve()
    await Promise.all([first, queued, closing])
    const late = await database.transaction((sql) => sql('DELETE FROM notes')).then(
      () => 'ran',
      (error: Error) => error.message,
    )
    is(late, 'Browser database closed', 'a new transaction after close')
    const reopened = browser(databasePath)
    try {
      is(await reopened.transaction(sql => sql('SELECT title FROM notes ORDER BY rowid')), [{ title: 'Coffee' }, { title: 'Tea' }], 'committed writes')
    } finally {
      await reopened.close()
    }
  },
  async 'a local store can resume tab communication after the previous listener closes'() {
    const database = browser(visit + '-tabs.sqlite')
    const tabs = database.tabs!
    const received: unknown[] = []
    const first = tabs.listen((message) => received.push(message))
    tabs.say({ status: 'previous' })
    first()
    const second = tabs.listen((message) => received.push(message))
    tabs.say({ status: 'reopened' })
    await until('the second listener receives the message', () => received.length > 0)
    is(received, [{ status: 'reopened' }], 'one active subscriber')
    second()
    await database.close()
  },
  async 'two devices: what one writes the other shows, and its query runs again by itself'() {
    const [a, b] = [await tab('a', 'alice'), await tab('b', 'bob')]
    const id = `t-${visit}`
    let shown: { votes: number }[] = []
    const live = b.db.from(tasks).where({ id }).watch()
    const stop = live.subscribe(() => {
      if (live.current.state === 'ready') shown = live.current.value
    })
    for (const x of [a, b]) x.one.hold()
    await a.db.sql("insert into tasks (id, title, workspace) values (?, 'x', 'one')", [id])
    await until('the other shows it', () => shown.length === 1)
    await Promise.all(
      [a, b].flatMap((x) => Array.from({ length: 10 }, () => x.db.sql("update tasks set votes = votes + 1 where id = ?", [id]))),
    )
    await until('every vote is shown', () => shown[0]!.votes === 20)
    await Promise.all([a.one.waitForPendingWrites(), b.one.waitForPendingWrites()])
    is((await tell('state')).rows.find((r: { id: string }) => r.id === id).votes, 20, 'the votes on the server')
    stop()
    for (const x of [a, b]) (close(x.sync), await x.database.close())
  },
  async 'a receiving constraint pauses both tabs and another tab can fix it and retry'() {
    const remote = await tab('sender', 'bob')
    const first = await tab('constraint', 'alice')
    const second = await tab('constraint', 'alice')
    const id = `unique-${visit}`
    const title = `tea-${visit}`
    await first.db.sql("CREATE UNIQUE INDEX only_tea ON tasks(title) WHERE title GLOB 'tea-*'")
    await first.db.sql("INSERT INTO tasks(id,title) VALUES('private',?)", [title])
    for (const x of [first, second, remote]) x.one.hold()
    await until('caught up before the conflict', () => [first, second, remote].every(x => x.status === 'synced'))
    await remote.db.sql("INSERT INTO tasks(id,title,workspace) VALUES(?,?,'one')", [id, title])
    await remote.one.waitForPendingWrites()
    await until('paused in both tabs', () => [first, second].every(x => x.status === 'localConflict'))
    const named = () => first.db.sql('SELECT id FROM tasks WHERE title=?', [title])
    is(await named(), [{ id: 'private' }], 'no replacement or partial apply')
    await second.db.sql("UPDATE tasks SET title='personal' WHERE id='private'")
    second.one.retry()
    await until('retry propagated to the connected tab', () => [first, second].every(x => x.status === 'synced'))
    is(await named(), [{ id }], 'received the change')
    is(await second.db.sql("SELECT title FROM tasks WHERE id='private'"), [{ title: 'personal' }], 'kept the draft')
    for (const x of [remote, first, second]) (close(x.sync), await x.database.close())
  },
  async 'two tabs of one file: one is connected, both write, and the second takes over'() {
    const first = await tab('c', 'alice')
    const second = await tab('c', 'alice')
    const id = `u-${visit}`
    for (const x of [first, second]) x.one.hold()
    await until('the first is synced', () => first.status === 'synced')
    await until('the second is told so', () => second.status === 'synced')
    await second.db.sql("insert into tasks (id, title, workspace) values (?, 'x', 'one')", [id])
    await second.one.waitForPendingWrites({ signal: AbortSignal.timeout(10_000) })
    close(first.sync)
    await first.database.close()
    await second.db.sql("update tasks set votes = 7 where id = ?", [id])
    await second.one.waitForPendingWrites({ signal: AbortSignal.timeout(10_000) })
    is((await tell('state')).rows.find((r: { id: string }) => r.id === id).votes, 7, 'the votes on the server')
    close(second.sync)
    await second.database.close()
  },
  async 'a tab that is not the one connected takes a room by the page, and both tabs show it'() {
    const [first, second] = [await tab('e', 'alice'), await tab('e', 'alice')]
    const room = `${visit}-`
    await tell('lines', { room, rows: 120 })
    first.one.hold()
    await until('the first is synced', () => first.status === 'synced')
    let shown: unknown[] = []
    const live = first.db.from(lines).where({ room }).watch()
    const stop = live.subscribe(() => {
      if (live.current.state === 'ready') shown = live.current.value
    })
    const there = second.one.partition(lines, room)
    const release = there.hold()
    await there.loadNewest()
    await until('the first tab shows a page', () => shown.length === 50)
    await second.one.loadRows(lines, [{ id: `${room}3` }])
    for (let i = 0; i < 2; i++) await there.loadOlder()
    await until('the first tab shows them all', () => shown.length === 120)
    release()
    is(shown.length, 120, 'what is kept')
    stop()
    for (const x of [second, first]) (close(x.sync), await x.database.close())
  },
  async 'removed from the device by the tab that is not connected: it is gone in both, and does not come back by itself'() {
    const [first, second] = [await tab('r', 'alice'), await tab('r', 'alice')]
    const room = `${visit}-r`
    await tell('lines', { room, rows: 10 })
    const here = async () => (await first.db.sql("select 1 from lines where room = ?", [room])).length
    const holds = [first, second].map((x) => x.one.partition(lines, room).hold())
    await until('it is here', async () => (await here()) === 10 && first.status === 'synced' && second.status === 'synced')
    await second.one.removeFromDevice()
    await tell('lines', { room, from: 10, rows: 5 })
    await until('both are told', () => first.status === 'removed' && second.status === 'removed')
    await new Promise((r) => setTimeout(r, 2000))
    is([await here(), (await first.db.sql("select 1 from tasks")).length], [0, 0], 'the rows')
    // Every screen lets go, and later one is opened again.
    for (const release of holds) release()
    await until('nobody holds it', () => first.status === 'connecting')
    const release = first.one.partition(lines, room).hold()
    await until('it is here again', async () => (await here()) === 15)
    release()
    for (const x of [second, first]) (close(x.sync), await x.database.close())
  },
  async 'a frame that holds is taken away without a word: the browser gives its lock back, and the connection ends'() {
    const first = await tab('c', 'alice')
    const remove = await frame('c', `${visit}-c`)
    await until('it is synced', () => first.status === 'synced')
    is(await locks('c'), 1, 'the locks')
    remove()
    const from = performance.now()
    await until('it is let go', () => first.status === 'connecting')
    is(await locks('c'), 0, 'the locks')
    close(first.sync)
    await first.database.close()
    return `after ${Math.round(performance.now() - from)} ms, looking every 500 and lingering 300`
  },
  async 'a frame that is connected is taken away without a word: the other goes on'() {
    const remove = await frame('d', `${visit}-d`)
    const second = await tab('d', 'alice')
    const room = `${visit}-e`
    await tell('lines', { room, rows: 3 })
    const release = second.one.partition(lines, room).hold()
    await until('it is here', async () => (await second.db.sql("select 1 from lines where room = ?", [room])).length === 3)
    remove()
    await tell('lines', { room, from: 3, rows: 1 })
    await until('it goes on', async () => (await second.db.sql("select 1 from lines where room = ?", [room])).length === 4)
    release()
    close(second.sync)
    await second.database.close()
  },
  async 'a write that is refused outlives the tab: it is told with what was written when the app is opened again'() {
    const [a, b] = [await tab('f', 'alice'), await tab('g', 'bob')]
    const id = `r-${visit}`
    for (const x of [a, b]) x.one.hold()
    await a.db.sql("insert into tasks (id, title, workspace) values (?, 'x', 'one')", [id])
    const state = async () => (await b.db.sql("select state from tasks where id = ?", [id]))[0]?.state
    await until('both have it', async () => (await state()) === 'open')
    b.network(false)
    await a.db.sql("update tasks set state = 'done' where id = ?", [id])
    await a.one.waitForPendingWrites({ signal: AbortSignal.timeout(10_000) })
    await b.db.sql("update tasks set state = 'doing' where id = ?", [id])
    b.network(true)
    await b.one.waitForPendingWrites({ signal: AbortSignal.timeout(10_000) })
    is(await state(), 'done', 'the row')
    close(b.sync)
    await b.database.close()
    const again = await tab('g', 'bob')
    const told: unknown[] = []
    // What the listener writes is in the transaction that forgets the change.
    again.sync.onFailedChange(async (f, tx) => {
      told.push([(f.key as { id: string }).id, f.change, f.values, f.failure.kind])
      await tx.sql('insert into kept(id,state) values(?,?)', [id, (f.values as { state: string }).state])
    })
    await until(
      'it is dealt with',
      async () => told.length > 0 && (await again.db.sql("select 1 from mofu_outcomes")).length === 0,
    )
    is(told, [[id, 'update', { state: 'doing' }, 'rejected']], 'what is told')
    is(await again.db.sql("select state from kept where id = ?", [id]), [{ state: 'doing' }], 'what the listener wrote')
    for (const x of [a, again]) (close(x.sync), await x.database.close())
  },
  async 'where nothing is kept, each tab is connected for itself'() {
    const tabs = [await tab(':memory:', 'alice'), await tab(':memory:', 'alice')]
    for (const t of tabs) t.one.hold()
    await until('both are synced', () => tabs.every((t) => t.status === 'synced'))
    for (const t of tabs) (close(t.sync), await t.database.close())
  },
  async 'a tab given a token is let in by it: the browser keeps a socket whose protocol the server took'() {
    const a = await tab(':memory:', 'alice', async () => 'alice')
    a.one.hold()
    await until('it is synced', () => a.status === 'synced')
    close(a.sync)
    await a.database.close()
  },
  async 'an atomic transaction written with the generated table API: the actor applies all of it or none, and the device ends with what the actor holds'() {
    const [a, b] = [await tab('atomic-a', 'alice'), await tab('atomic-b', 'bob')]
    const [p, q, r, s] = ['p', 'q', 'r', 's'].map((x) => `w${x}-${visit}`) as [string, string, string, string]
    const mine = (rows: Record<string, any>[]) =>
      rows
        .map((x) => x.id)
        .filter((id) => id.startsWith('w') && id.endsWith(visit))
        .sort()
    const failed: string[] = []
    b.sync.onFailedChange((f) => void failed.push(`${(f.key as { id: string }).id} ${f.failure.kind}`))
    for (const x of [a, b]) x.one.hold()
    await a.db.insert(tasks, { id: p, title: 'x', workspace: 'one' })
    await until('the other has it', async () => mine(await b.rows()).length === 1)
    // The other is away while the row is deleted, and writes to it in a transaction with a row of its own.
    b.network(false)
    await a.db.from(tasks).where({ id: p }).delete()
    await a.one.waitForPendingWrites()
    // A query made otherwise than through `tx` waits for the transaction, a read as a write does.
    let read = false
    await b.one.atomic(async (tx) => {
      await tx.insert(tasks, { id: q, title: 'x', workspace: 'one' })
      await tx.from(tasks).where({ id: p }).update({ title: 'y' })
      void b.db.sql("select 1").then(() => (read = true))
      await new Promise((done) => setTimeout(done, 300))
      is(read, false, 'a read made outside the transaction')
    })
    await until('the read is made once the transaction has ended', () => read)
    is(mine(await b.rows()), [p, q], 'what the device shows before the actor has answered')
    b.network(true)
    await b.one.waitForPendingWrites()
    await until('the app is told of both', () => failed.length === 2)
    is(failed.sort(), [`${p} rowDeleted`, `${q} rejected`], 'what was not applied')
    is(mine(await b.rows()), [], 'what the device shows')
    is(mine((await tell('state')).rows), [], 'what the actor holds')
    // One whose writes are all applied stands, and what throws in one writes nothing.
    await b.one.atomic(async (tx) => {
      await tx.insert(tasks, { id: r, title: 'x', workspace: 'one' })
      await tx.sql("insert into tasks (id,title,workspace) values(?,'x','one')", [s])
    })
    const thrown = await b.one
      .atomic(async (tx) => {
        await tx.from(tasks).where({ id: r }).delete()
        throw new Error('no')
      })
      .catch((e: Error) => e.message)
    is(thrown, 'no', 'what it threw')
    await b.one.waitForPendingWrites()
    is(mine((await tell('state')).rows), [r, s], 'what the actor holds')
    await until('the other has them', async () => mine(await a.rows()).length === 2)
    for (const x of [a, b]) (close(x.sync), await x.database.close())
  },
  async 'migrations: each file is run once, in order, and one added later is run alone'() {
    const client = browser(`${visit}-migrations.sqlite3`)
    const db = new Session((query, args) => client.transaction(sql => sql(query, args)))
    const migrations = (...steps: string[][]) =>
      client.transaction((sql) =>
        migrate(sql, {
          schema: { version: 1, tables: [] },
          definitions: [],
          migrations: steps.map((statements, i) => ({ name: String(i), checksum: String(i), statements })),
        }),
      )
    const first = ['CREATE TABLE notes(id text PRIMARY KEY NOT NULL)', "INSERT INTO notes VALUES ('one')"]
    const second = ['ALTER TABLE notes ADD body text']
    await migrations(first)
    await migrations(first)
    await migrations(first, second)
    is(await db.sql("select * from notes"), [{ id: 'one', body: null }], 'the table after both')
    is(await db.sql("PRAGMA user_version"), [{ user_version: 0 }], 'the host keeps user_version')
    const failed = await migrations(first, second, ['ALTER TABLE notes ADD title text', 'INSERT INTO nowhere VALUES(1)']).then(
      () => null,
      (e: Error) => e.message,
    )
    is(/nowhere/.test(failed ?? ''), true, `what the failing file said: ${failed}`)
    is(await db.sql("select * from notes"), [{ id: 'one', body: null }], 'the table after one that failed')
    await client.close()
  },
  async 'a first view of many rows, written to while it comes'() {
    const have = (await tell('state')).rows.length
    if (have < 20_000) await tell('insert', { from: have, rows: 20_000, size: 200 })
    const a = await tab('d', 'alice')
    const from = performance.now()
    a.one.hold()
    const id = `v-${visit}`
    await a.db.sql("insert into tasks (id, title, workspace) values (?, 'x', 'one')", [id])
    await until('it is all here', async () => a.status === 'synced')
    const took = Math.round(performance.now() - from)
    const rows = await a.rows()
    is(
      rows,
      (await tell('state')).rows.map(({ id, title, votes }: Record<string, unknown>) => ({ id, title, votes })),
      'the rows',
    )
    close(a.sync)
    await a.database.close()
    return `${rows.length} rows in ${took} ms`
  },
}

if (params.has('room')) {
  const it = await tab(params.get('file')!, 'alice')
  it.one.partition(lines, params.get('room')!).hold()
  await until('it is synced', () => it.status === 'synced')
  parent.postMessage(`${params.get('file')} ${params.get('room')}`, '*')
  await new Promise(() => {})
}
let failed = 0
out.textContent = navigator.userAgent
for (const [name, run] of Object.entries(tests)) {
  try {
    say(`ok    ${name}${((x) => (x ? ` (${x})` : ''))(await run())}`)
  } catch (e) {
    failed++
    say(`FAIL  ${name}: ${(e as Error).message}`)
  }
}
say(failed ? `${failed} failed` : 'all passed')
