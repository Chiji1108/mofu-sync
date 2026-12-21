import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { notes as testServer } from '../../../native/test/host.ts'
import { notes, open, preferences, notebook, comments } from '../../../examples/notes/generated/mofu.ts'
import { sqlite } from '../src/node.ts'
import { add } from '../src/index.ts'

async function until(check: () => boolean | Promise<boolean>) {
  const end = Date.now() + 5000
  while (!(await check())) {
    if (Date.now() > end) throw new Error('Timed out waiting for a local query')
    await delay(5)
  }
}

test('read requests preserve the host connection’s query_only setting on success and failure', async (t) => {
  const handle = new DatabaseSync(':memory:')
  const database = sqlite(handle)
  const db = await open({ database })
  t.after(async () => {
    db.close()
    await database.close()
    handle.close()
  })
  for (const mode of [1, 0]) {
    handle.exec('PRAGMA query_only=' + mode)
    assert.equal(await db.from(notes).count(), 0)
    assert.equal(handle.prepare('PRAGMA query_only').get()?.query_only, mode)
    await assert.rejects(db.snapshot((sql) => sql('WITH a AS (SELECT 1) DELETE FROM notes')), /readonly/)
    assert.equal(handle.prepare('PRAGMA query_only').get()?.query_only, mode)
  }
})

test('app SQL cannot commit an atomic block or keep writing after an automatic rollback', async (t) => {
  const database = sqlite()
  const db = await open({ database })
  t.after(async () => {
    db.close()
    await database.close()
  })
  const home = db.notebook('home')
  const insert = "INSERT INTO notes (id,title,notebook) VALUES ('a','don''t; commit','home')"
  for (const command of [
    '/* keep */ -- \n COMMIT',
    'END TRANSACTION',
    'SAVEPOINT a',
    'ROLLBACK',
    'SELECT 1; COMMIT',
    'PRAGMA query_only=OFF',
  ]) {
    await assert.rejects(
      db.atomic(notebook, 'home', async (tx) => {
        await tx.sql(insert)
        await tx.sql(command)
      }),
      /manages|one SQLite/,
    )
    assert.equal(await home.from(notes).count(), 0)
    assert.equal((await home.delivery().get()).writes, 0)
  }
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.sql(insert)
      await assert.rejects(tx.sql(insert.replace('INSERT', 'INSERT OR ROLLBACK')), /UNIQUE/)
      await tx.sql(insert)
    }),
    /rolled back/,
  )
  assert.equal(await home.from(notes).count(), 0)
  assert.equal((await db.sql("SELECT 'a;b' AS x; -- one statement"))[0]?.x, 'a;b')
  assert.equal((await db.sql('PRAGMA table_info(notes)')).length, 10)
  await db.sql(insert)
  assert.equal(await home.from(notes).count(), 1)
})

test('typed filters, defaults and live queries publish commits only', async (t) => {
  const database = sqlite()
  const db = await open({ database })
  t.after(() => {
    db.close()
    database.close()
  })
  const q = db
    .from(notes)
    .where(notes.c.starred.eq(true).and(notes.c.rating.ne(null)))
    .orderBy(notes.c.title.desc())
  const live = q.watch()
  const events: string[][] = []
  const stop = live.subscribe(() => {
    if (live.current.state === 'ready') events.push(live.current.value.map((n) => n.id))
  })
  await until(() => events.length === 1)
  await db.transaction(async (tx) => {
    await tx.insert(notes, { id: 'a', title: "' SQL ?", rating: 2.5, starred: true })
    await tx.insert(notes, { id: 'b', title: 'two', rating: 1, starred: true, tags: ['a', 1], attributes: { hot: true, n: null } })
    await tx.insert(preferences, { id: 1, value: 'local' })
  })
  await until(() => events.length === 2)
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.from(notes).where(notes.c.starred.eq(true)).delete()
      throw new Error('aborted')
    }),
    /aborted/,
  )
  await db.sql('UPDATE notes SET draft=? WHERE id=?', ['editing', 'a'])
  assert.equal(await q.count(), 2)
  assert.deepEqual((await q.first())?.attributes, { hot: true, n: null })
  assert.equal((await db.from(notes).where(notes.c.id.eq('a')).first())?.draft, 'editing')
  assert.deepEqual(events.slice(0, 2), [[], ['b', 'a']])
  stop()
  await assert.rejects(db.from(notes).delete(), /where/)
  if (false) {
    // @ts-expect-error a boolean predicate is typed
    notes.c.starred.eq(1)
    // @ts-expect-error inserts require a title
    await db.insert(notes, { id: 'x' })
    // @ts-expect-error another table's columns don't fit
    await db.from(notes).where(comments.c.note.eq('a')).all()
    await db
      .from(notes)
      .where(notes.c.id.eq('x'))
      // @ts-expect-error only numeric columns can be incremented
      .update({ title: add(1) })
  }
})

test('generated client and actor sync through workerd, over HTTP and an optional socket', async (t) => {
  const host = await testServer()
  t.after(host.close)
  const clients = await Promise.all(
    [false, true].map(async (realtime) => {
      const database = sqlite()
      const db = await open({
        database,
        identity: 'demo',
        server: host.server,
        token: async () => 'local-test',
        realtime,
        pollInterval: 100,
      })
      const actor = db.actor(notebook, 'one')
      const release = actor.hold()
      t.after(() => {
        release()
        db.close()
        database.close()
      })
      return { db, actor }
    }),
  )
  const [first, second] = clients as [(typeof clients)[number], (typeof clients)[number]]
  await until(() => clients.every((x) => x.actor.connection.current === 'synced'))
  await first.db.insert(notes, { id: 'a', notebook: 'one', title: 'local', draft: 'secret', preview: new Uint8Array([0, 255]) })
  await first.actor.waitForPendingWrites({ signal: AbortSignal.timeout(5000) })
  const live = second.db.from(notes).watch()
  const stop = live.subscribe(() => {})
  t.after(stop)
  await until(() => live.current.state === 'ready' && live.current.value.length === 1)
  const row = await second.db.from(notes).first()
  assert.equal(row?.draft, null)
  assert.deepEqual(row?.preview, new Uint8Array([0, 255]))
  await Promise.all(
    clients.map(({ db }) =>
      db
        .from(notes)
        .where(notes.c.id.eq('a'))
        .update({ views: add(3) }),
    ),
  )
  await until(async () => (await first.db.from(notes).first())?.views === 6)
  await until(async () => (await second.db.from(notes).first())?.views === 6)
  assert.equal((await first.db.from(notes).first())?.draft, 'secret')
  const failures: unknown[] = []
  first.db.sync!.onFailedChange((change) => failures.push(change))
  await first.db.atomic(notebook, 'one', async (tx) => {
    await tx.from(notes).where(notes.c.id.eq('a')).update({ title: '' })
    await tx.insert(notes, { notebook: 'one', id: 'b', title: 'also refused' })
  })
  await until(() => failures.length === 2)
  assert.equal((await first.db.from(notes).first())?.title, 'local')
  assert.equal(await first.db.from(notes).count(), 1)
  await second.db.insert(comments, { id: 'one', note: 'a', notebook: 'one', body: 'what' })
  await second.actor.waitForPendingWrites({ signal: AbortSignal.timeout(5000) })
  await first.actor.partition(comments, 'a').loadNewest({ signal: AbortSignal.timeout(5000) })
  assert.equal((await first.db.from(comments).first())?.body, 'what')
})

test('anonymous local edits are tracked before a server exists and claimed once on sign-in', async (t) => {
  const database = sqlite()
  const offline = await open({ database })
  await offline.atomic(notebook, 'home', async (tx) => {
    await tx.insert(notes, { id: 'a', title: 'offline', notebook: 'home' })
    await tx.sql('UPDATE notes SET views=views+1 WHERE id=?', ['a'])
  })
  await offline.insert(notes, { id: 'b', title: 'personal' })
  assert.equal((await offline.sql('SELECT * FROM mofu_outbox')).length, 2)
  offline.close()

  const host = await testServer()
  const remote = sqlite()
  const config = { server: host.server, identity: 'demo', token: async () => 'local-test', pollInterval: false } as const
  const phone = await open({ database, ...config })
  const peer = await open({ database: remote, ...config })
  t.after(async () => {
    phone.close()
    peer.close()
    await Promise.all([database.close(), remote.close(), host.close()])
  })
  const signal = AbortSignal.timeout(5000)
  await phone.actor(notebook, 'home').sync({ signal })
  await peer.actor(notebook, 'home').sync({ signal })
  assert.deepEqual(
    (await peer.from(notes).all()).map((x) => [x.id, x.views]),
    [['a', 1]],
  )
  assert.equal((await phone.sql('SELECT * FROM mofu_outbox')).length, 0)
  await assert.rejects(open({ database, identity: 'other' }), /another identity/)
  await assert.rejects(open({ database }), /another identity/)
})

test('a failed migration restores tracking and leaves an anonymous file unclaimed', async (t) => {
  const { schema, tables } = await import('../../../examples/notes/generated/mofu.ts')
  const { openDatabase } = await import('../src/index.ts')
  const database = sqlite()
  t.after(async () => database.close())
  const db = await open({ database })
  const bad = {
    ...schema,
    migrations: [
      ...schema.migrations,
      {
        name: '9999_fault',
        checksum: 'bad',
        statements: ['ALTER TABLE notes ADD COLUMN test INTEGER', 'SELECT * FROM missing'],
      },
    ],
  }
  await db.sql("UPDATE mofu_client SET tables='previous'")
  await assert.rejects(openDatabase(bad, tables, { database, identity: 'demo' }), /missing/)
  assert.deepEqual((await db.sql('SELECT account FROM mofu_client'))[0]?.account, '')
  assert.equal((await db.sql("SELECT * FROM pragma_table_info('notes') WHERE name='test'")).length, 0)
  await db.insert(notes, { id: 'x', title: 'tracked', notebook: 'home' })
  assert.equal((await db.sql('SELECT * FROM mofu_outbox')).length, 1)
  db.close()
})

test('a scoped status follows a record through rejection, offline correction and confirmation', async (t) => {
  const host = await testServer()
  const database = sqlite()
  const db = await open({ database, identity: 'demo', server: host.server, token: async () => 'local-test', pollInterval: false })
  t.after(async () => {
    db.close()
    await database.close()
    await host.close()
  })
  const space = db.notebook("client/端末'1")
  const status = space.status(notes, { id: "one'1" })
  const signal = AbortSignal.timeout(8_000)
  const live = status.watch()
  const changes: number[] = []
  const stop = live.subscribe(() => {
    if (live.current.state === 'ready') changes.push(live.current.value.pending)
  })
  t.after(stop)
  assert.deepEqual(await status.get(), { pending: 0, isConfirmed: false, arrival: null, failures: [] })
  await space.insert(notes, { id: "one'1", title: '' })
  await space.sync({ signal })
  const [issue] = (await status.get()).failures
  assert.ok(issue)
  assert.deepEqual(issue.failure, { kind: 'rejected', reason: 'Give this note a title' })
  assert.equal((await space.status(notes, { id: 'abc' }).get()).failures.length, 0)
  assert.throws(() => db.notebook('other').resolve(issue), /different actor/)
  await assert.rejects(
    space.resolve(issue, async () => {
      throw new Error('later')
    }),
    /later/,
  )
  assert.deepEqual((await status.get()).failures, [issue])
  const fix = () => space.resolve(issue, async (tx) => tx.insert(notes, { id: "one'1", title: 'Done' }))
  assert.deepEqual(await Promise.all([fix(), fix()]), [true, false])
  await space.sync({ signal })
  const approved = await status.get()
  assert.equal(approved.isConfirmed, true)
  assert.equal(approved.pending, 0)
  assert.deepEqual(approved.failures, [])
  await until(() => live.current.state === 'ready' && live.current.value.isConfirmed)
  assert.equal(changes.at(-1), 0)
  if (false) {
    // @ts-expect-error Missing a component of the compound key.
    space.status(comments, { other: 'a' })
    // @ts-expect-error A local table can't be in the notebook scope.
    space.status(preferences, { id: 1 })
  }
})

test('reactive page distinguishes local rows from held server coverage', async (t) => {
  const host = await testServer()
  t.after(host.close)
  const device = async () => {
    const database = sqlite()
    const db = await open({ database, identity: 'demo', server: host.server, token: async () => 'local-test', pollInterval: false })
    t.after(async () => {
      db.close()
      await database.close()
    })
    return db.notebook('book')
  }
  const a = await device(),
    b = await device()
  const options = { signal: AbortSignal.timeout(8_000) }
  await a.transaction(async (tx) => {
    for (let i = 0; i < 54; i++) await tx.insert(comments, { id: String(i), note: 'one', body: 'msg ' + i })
    await tx.insert(comments, { id: 'else', note: 'two', body: 'other' })
  })
  await a.sync(options)
  await b.sync(options)
  const slice = b.page(comments, { size: 50, partition: 'one' })
  const live = slice.watch()
  const release = live.subscribe(() => {})
  t.after(release)
  await until(() => live.current.state === 'ready' && live.current.value.coverage === 'notLoaded')
  const thread = b.actor.partition(comments, 'one')
  await thread.loadNewest(options)
  await until(() => live.current.state === 'ready' && live.current.value.coverage === 'partial')
  const first = await slice.get()
  assert.equal(first.rows[0]?.id, '53')
  assert.equal(first.hasMoreLocal, false)
  assert.equal((await b.page(comments, { size: 10, partition: 'one' }).get()).hasMoreLocal, true)
  assert.equal((await b.page(comments, { size: 10, partition: 'two' }).get()).rows.length, 0)
  await thread.loadOlder(options)
  await until(() => live.current.state === 'ready' && live.current.value.coverage === 'complete')
  const all = await slice.get()
  assert.equal(all.hasMoreLocal, true)
  assert.equal(all.rows.length, 50)
  await b.insert(comments, { id: 'unsent', note: 'one', body: 'offline' })
  assert.equal((await slice.get()).rows[0]?.id, 'unsent')
  if (false) {
    // @ts-expect-error partitionBy requires a value
    b.page(comments, { size: 10 })
    // @ts-expect-error note ids are strings
    b.page(comments, { size: 10, partition: 123 })
    // @ts-expect-error notes are held whole
    b.page(notes, { size: 10 })
    // @ts-expect-error the partition handle checks the same schema
    b.actor.partition(comments, 123)
  }
})

test('delivery summarizes the whole file or one actor and separates refusals from unsent work', async (t) => {
  const host = await testServer()
  t.after(host.close)
  const database = sqlite()
  t.after(() => database.close())
  const local = await open({ database })
  const room = 'a/東京/' + crypto.randomUUID()
  const other = 'b/' + crypto.randomUUID()
  const live = local.delivery().watch()
  const release = live.subscribe(() => {})
  await until(() => live.current.state === 'ready' && !live.current.value.needsSync)
  await local.notebook(room).insert(notes, { id: 'a', title: 'Share' })
  await local.notebook(other).insert(notes, { id: 'b', title: '' })
  await until(() => live.current.state === 'ready' && live.current.value.writes === 2)
  assert.equal((await local.notebook(other).delivery().get()).writes, 1)
  assert.deepEqual(
    (await local.delivery().get()).actors.map((a) => a.id),
    [room, other],
  )
  release()
  local.close()
  const db = await open({ database, identity: 'demo', server: host.server, token: async () => 'local-test', pollInterval: false })
  try {
    const signal = AbortSignal.timeout(10000)
    await db.syncPending({ signal })
    await until(async () => !(await db.delivery().get()).needsSync)
    assert.equal((await db.delivery().get()).failures, 1)
    assert.equal((await db.notebook(room).delivery().get()).actors.length, 0)
    assert.deepEqual(await db.syncPending({ signal }), [])
    await assert.rejects(db.syncPending({ signal: AbortSignal.abort() }), { name: 'AbortError' })
  } finally {
    db.close()
  }
})

test('reject an unsafe endpoint before claiming or installing the file', async (t) => {
  const database = sqlite()
  t.after(() => database.close())
  for (const server of [
    'http://service.test',
    'ws://service.test',
    'https://user@service.test',
    'https://app.test/sync?a',
    'https://app.test/#who',
    'file:///sync',
  ]) {
    await assert.rejects(open({ database, server, identity: 'other' }), /HTTPS/)
  }
  const db = await open({ database, identity: 'demo' })
  db.close()
})
