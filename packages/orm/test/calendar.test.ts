import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { calendar } from '../../../native/test/host.ts'
import {
  account,
  assignments,
  days,
  DayID,
  patterns,
  PatternID,
  relations,
  coworkers,
  CoworkerID,
  open,
  ShiftKind,
} from '../../../examples/calendar/generated/mofu.ts'
import { notes } from '../../../examples/notes/generated/mofu.ts'
import { add, dateOnly, instant, timeOnly, sql } from '../src/index.ts'
import { sqlite } from '../src/node.ts'

const morning = { id: PatternID('morning'), label: 'Morning', start: timeOnly('07:30:00') }
const day = { id: DayID('leap'), date: dateOnly('2024-02-29'), pattern: morning.id, updatedAt: instant(-123) }
async function until(condition: () => boolean) {
  const end = Date.now() + 5000
  while (!condition()) {
    if (Date.now() > end) throw new Error('Expected a new result')
    await delay(5)
  }
}

test('one scoped snapshot shares typed joins and handles other SQLite connections', async (t) => {
  const path = mkdtempSync(tmpdir() + '/calendar-')
  const file = path + '/db'
  const connection = new DatabaseSync(file)
  connection.exec('PRAGMA journal_mode=WAL')
  const database = sqlite(connection)
  const other = new DatabaseSync(file)
  const db = await open({ database })
  t.after(async () => {
    db.close()
    await database.close()
    connection.close()
    other.close()
    rmSync(path, { force: true, recursive: true })
  })
  const mine = db.account('one')
  const theirs = db.account('two')
  let calls = 0
  const request = mine.request(async (tx) => {
    calls++
    const rows = await tx.from(days).orderBy(days.c.date.asc()).include(relations.days.pattern).all()
    return { rows, count: await tx.from(days).count() }
  })
  const one = request.watch()
  const two = request.watch()
  let a = 0,
    b = 0
  t.after(one.subscribe(() => a++))
  t.after(two.subscribe(() => b++))
  await until(() => a === 1 && b === 1)
  assert.equal(calls, 1)
  await mine.insert(coworkers, { id: CoworkerID(), name: 'Ada' })
  await mine.atomic(async (tx) => {
    await tx.insert(days, day)
    await tx.insert(days, { ...day, id: DayID(), date: dateOnly('2024-03-01'), pattern: null })
  })
  await until(() => a === 2 && b === 2)
  assert.equal(calls, 2)
  await theirs.insert(patterns, morning)
  await until(() => calls >= 3)
  const state = one.current
  if (state.state !== 'ready') return assert.fail('Expected the first request')
  assert.equal(state.value.count, 2)
  assert.deepEqual(
    state.value.rows.map((r) => r.related),
    [{ state: 'unavailable', id: morning.id }, { state: 'none' }],
  )
  assert.equal(await theirs.from(days).count(), 0)
  assert.equal((await mine.from(days).select({ id: days.c.id }).all()).length, 2)
  assert.equal(a, 2)
  await theirs.from(patterns).where({ id: morning.id }).delete()
  await until(() => calls >= 4)
  // This connection never calls into the SDK.
  other
    .prepare('INSERT INTO patterns(id,label,start,account) VALUES(?,?,?,?)')
    .run(morning.id, morning.label, morning.start, mine.id)
  await until(() => a === 3 && b === 3)
  const joined = mine.from(days).where({ id: day.id }).include(relations.days.pattern)
  assert.deepEqual((await joined.first())?.related, {
    state: 'loaded',
    value: { ...morning, kind: ShiftKind.work, account: 'one' },
  })
  assert.equal(await mine.from(days).limit(0).first(), undefined)
  assert.equal(await mine.from(days).limit(0).include(relations.days.pattern).first(), undefined)

  const pair = await mine
    .request(async (tx) => {
      const n = await tx.from(days).count()
      other.exec("DELETE FROM days WHERE id='leap'")
      return [n, await tx.from(days).count()]
    })
    .get()
  assert.deepEqual(pair, [2, 2])
  await until(() => a === 4 && b === 4)
  await assert.rejects(mine.request((tx) => tx.sql('COMMIT')).get(), /SELECT/)
  await assert.rejects(mine.request((tx) => tx.sql('WITH f AS (SELECT 1) DELETE FROM days')).get(), /read.?only/i)
  await assert.rejects(theirs.insert(days, { ...day, account: 'one' }), /different actor/)
  await assert.rejects(mine.from(days).delete(), /where/)
  // @ts-expect-error The actor column is immutable in this scope.
  await assert.rejects(mine.from(days).where({ id: day.id }).update({ account: 'two' }), /Cannot change actor/)
  // @ts-expect-error Tables from another actor are excluded.
  assert.throws(() => mine.from(notes), /outside/)
  for (const id of ['', '.', '..', 'a\0b', '\ud800']) {
    assert.throws(() => db.account(id), /valid id/)
    await assert.rejects(
      db.atomic(account, id, async () => assert.fail('invalid id')),
      /valid id/,
    )
  }
  assert.throws(() => dateOnly('2023-02-29'))
  assert.throws(() => timeOnly('24:00:00'))
  assert.throws(() => instant(Infinity))
  assert.throws(() => DayID(''))
  for (const value of ['1900-02-29', '2024-02-30', '2024-00-05', '2024-02-31'])
    assert.throws(() => other.prepare('UPDATE days SET date=?').run(value), /CHECK/)
  assert.throws(() => other.exec("UPDATE patterns SET kind='foo'"), /CHECK/)
  assert.throws(() => other.exec("UPDATE patterns SET start='24:00:00'"), /CHECK/)
  if (false) {
    // @ts-expect-error Distinct nominal ID types cannot be interchanged.
    days.c.id.eq(morning.id)
    // @ts-expect-error Wrong reference type.
    await mine.insert(days, { ...day, pattern: day.id })
    // @ts-expect-error Not an enum case.
    await mine.insert(patterns, { ...morning, kind: 'party' })
    // @ts-expect-error Only a time of day is valid.
    patterns.c.start.eq(day.date)
    await mine
      .from(days)
      .where({ id: day.id })
      // @ts-expect-error Temporal values do not accept numeric deltas.
      .update({ updatedAt: add(1) })
    // @ts-expect-error Mismatched relation source.
    mine.from(patterns).include(relations.days.pattern)
    // @ts-expect-error Read requests cannot write.
    mine.request((tx) => tx.from(days).where({ id: day.id }).delete())
  }
})

test('a partial replica keeps the ref until the target page arrives over HTTP', async (t) => {
  const host = await calendar()
  t.after(host.close)
  const device = async () => {
    const database = sqlite()
    const db = await open({
      database,
      identity: 'demo',
      server: host.server,
      token: async () => 'local-calendar',
      pollInterval: false,
    })
    t.after(async () => {
      db.close()
      await database.close()
    })
    return db.account('demo')
  }
  const signal = AbortSignal.timeout(8000)
  const writer = await device()
  await writer.atomic(async (tx) => {
    await tx.insert(patterns, morning)
    await tx.insert(days, { ...day, reminder: timeOnly('06:30:00') })
  })
  await writer.sync({ signal })
  const reader = await device()
  await reader.sync({ signal })
  const query = reader.from(days).include(relations.days.pattern)
  const first = await query.first()
  assert.deepEqual(first?.row, { ...day, account: 'demo', reminder: null })
  assert.deepEqual(first?.related, { state: 'unavailable', id: morning.id })
  assert(first)
  await assert.rejects(
    reader.loadMissing(relations.days.pattern, [{ ...first, row: { ...first.row, account: 'other' } }], { signal }),
    /another actor/,
  )
  assert.equal(await reader.loadMissing(relations.days.pattern, [first, first], { signal }), 1)
  assert.equal(await reader.loadMissing(relations.days.pattern, await query.all(), { signal }), 0)
  await reader.partition(patterns).loadNewest({ signal })
  assert.deepEqual((await query.first())?.related, { state: 'loaded', value: { ...morning, kind: 'work', account: 'demo' } })
  await reader
    .from(days)
    .where({ id: day.id })
    .update({ updatedAt: instant(123) })
  await reader.sync({ signal })
  await writer.sync({ signal })
  assert.equal((await writer.from(days).first())?.updatedAt, 123)
  assert.equal((await writer.from(days).first())?.reminder, '06:30:00')
})

test('closing an account forgets cached rows and suppresses snapshots still being read', async (t) => {
  const database = sqlite()
  const db = await open({ database })
  const entered = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  t.after(async () => {
    resume.resolve()
    db.close()
    await database.close()
  })
  const account = db.account('first')
  await account.insert(days, day)
  const rows = account.from(days).watch()
  const stopRows = rows.subscribe(() => {})
  await until(() => rows.current.state === 'ready')
  let delivered = 0
  const request = account
    .request(async (reader) => {
      const result = await reader.from(days).all()
      entered.resolve()
      await resume.promise
      return result
    })
    .watch()
  const stop = request.subscribe(() => delivered++)
  await entered.promise
  db.close()
  resume.resolve()
  await database.transaction(async (sql) => sql('SELECT 1'))
  assert.deepEqual(rows.current, { state: 'loading' })
  assert.deepEqual(request.current, { state: 'loading' })
  assert.equal(delivered, 0)
  assert.throws(() => request.subscribe(() => {}), /Database closed/)
  stop()
  stopRows()
})

test('a custom predicate tracks nested reads, shares work and forgets idle results', async (t) => {
  const database = sqlite()
  const db = await open({ database })
  t.after(async () => {
    db.close()
    await database.close()
  })
  const mine = db.account('one')
  await mine.insert(days, day)
  let calls = 0
  const snapshot = mine
    .request(async (tx) => {
      calls++
      const count = await tx
        .from(days)
        .where(sql<boolean>`EXISTS (/* from SQL */ SELECT 1 FROM coworkers WHERE account=${tx.actorID!})`)
        .count()
      return {
        n: BigInt(count),
        items: new Map([['bytes', new Uint8Array([count])]]),
        missing: undefined,
        dates: new Set([new Date(0)]),
      }
    })
    .watch()
  let heard = 0
  const duplicate = () => {
    heard++
  }
  const a = snapshot.subscribe(duplicate)
  const b = snapshot.subscribe(duplicate)
  await until(() => heard === 2)
  assert.equal(calls, 1)
  a()
  a()
  await mine.insert(patterns, morning)
  await db.from(patterns).count()
  assert.equal(calls, 1)
  await mine.insert(coworkers, { id: CoworkerID('a'), name: 'Anne' })
  await until(() => heard === 3)
  const ready = snapshot.current
  if (ready.state !== 'ready') return assert.fail('Expected a ready result')
  assert.equal(ready.value.n, 1n)
  await mine.insert(coworkers, { id: CoworkerID('b'), name: 'Bo' })
  await until(() => calls >= 3)
  await db.from(days).count()
  assert.equal(heard, 3)
  b()
  assert.equal(snapshot.current.state, 'loading')
  const stop = snapshot.subscribe(duplicate)
  await until(() => heard === 4)
  assert.equal(calls, 4)
  stop()
})

test('COUNT through a view follows schema-only changes and skips unrelated writes', async (t) => {
  const database = sqlite()
  const db = await open({ database })
  const mine = db.account('one')
  await mine.insert(days, day)
  await db.sql('CREATE VIEW visible AS SELECT account FROM days')
  let count = -1
  let calls = 0
  const request = mine
    .request(async (reader) => {
      calls++
      return Number((await reader.sql('SELECT count(*) AS n FROM visible WHERE account=?', [reader.actorID!]))[0]!.n)
    })
    .watch()
  const stop = request.subscribe(() => {
    if (request.current.state === 'ready') count = request.current.value
  })
  t.after(async () => {
    stop()
    db.close()
    await database.close()
  })
  await until(() => count === 1)
  await mine.insert(patterns, morning)
  await db.from(days).count()
  assert.equal(calls, 1)
  await db.transaction(async (tx) => {
    await tx.sql('DROP VIEW visible')
    await tx.sql('CREATE VIEW visible AS SELECT account FROM coworkers')
  })
  await until(() => count === 0)
  await mine.insert(coworkers, { id: CoworkerID('coworker'), name: 'Sam' })
  await until(() => count === 1)
  assert.equal(calls, 3)
})

test('typed reads and subscriptions stay available under a WAL writer', async (t) => {
  const folder = mkdtempSync(tmpdir() + '/mofu-snapshot-')
  const file = folder + '/db'
  const connection = new DatabaseSync(file)
  const database = sqlite(connection)
  connection.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=10')
  const db = await open({ database })
  const writer = new DatabaseSync(file)
  t.after(async () => {
    if (writer.isTransaction) writer.exec('ROLLBACK')
    writer.close()
    db.close()
    await database.close()
    connection.close()
    rmSync(folder, { force: true, recursive: true })
  })
  const scope = db.account('one')
  await scope.insert(days, day)
  const query = scope.from(days)
  writer.exec('BEGIN IMMEDIATE; DELETE FROM days')
  assert.equal((await query.first())?.id, day.id)
  assert.equal(await query.count(), 1)
  assert.equal((await query.select({ id: days.c.id }).first())?.id, day.id)
  assert.equal((await query.include(relations.days.pattern).first())?.related.state, 'unavailable')
  const live = query.watch()
  const stop = live.subscribe(() => {})
  t.after(stop)
  await until(() => live.current.state === 'ready' && live.current.value.length === 1)
  writer.exec('COMMIT')
  await until(() => live.current.state === 'ready' && live.current.value.length === 0)
})

test('the external commit monitor retries a transient exclusive SQLite lock', async (t) => {
  const folder = mkdtempSync(tmpdir() + '/mofu-busy-')
  const file = folder + '/db'
  const connection = new DatabaseSync(file)
  const database = sqlite(connection)
  connection.exec('PRAGMA busy_timeout=10; PRAGMA journal_mode=DELETE; CREATE TABLE app(id INTEGER)')
  const writer = new DatabaseSync(file)
  let changes = 0
  const stop = database.committed(() => changes++)
  t.after(async () => {
    stop()
    writer.close()
    await database.close()
    connection.close()
    rmSync(folder, { force: true, recursive: true })
  })
  writer.exec('BEGIN EXCLUSIVE; INSERT INTO app VALUES(1)')
  await delay(675)
  assert.equal(changes, 0)
  writer.exec('COMMIT')
  await until(() => changes === 1)
})

test('reverse paths page parents, preserve missing children and refresh on nested writes', async (t) => {
  await using db = await open(':memory:')
  const mine = db.account('mine')
  const other = db.account('Mine')
  const first = CoworkerID('a')
  const absent = CoworkerID('b')
  const later = { ...day, id: DayID('next') }
  const extra = { ...morning, id: PatternID('extra'), label: 'Evening' }
  await mine.insertMany(patterns, [extra, morning])
  await mine.insertMany(days, [later, day, { ...day, id: DayID('none'), pattern: null }])
  await mine.insertMany(assignments, [
    { day: day.id, coworker: absent, role: 'Backup' },
    { day: day.id, coworker: first, role: 'Lead' },
  ])
  await other.insert(assignments, { day: day.id, coworker: first, role: 'Private' })
  await other.insert(coworkers, { id: first, name: 'Secret' })
  const crew = relations.assignments.day.including(relations.assignments.coworker)
  const path = relations.days.pattern.includingMany(crew)
  const base = mine.from(patterns).orderBy(patterns.c.label.desc())
  const week = base.limit(1).includeMany(path)
  const event = (await week.all())[0]!
  assert.deepEqual(event.children.map(d => d.row.id), [day.id, later.id])
  assert.deepEqual(event.children[0]!.children.map(c => c.row.role), ['Lead', 'Backup'])
  assert.deepEqual(event.children[0]!.children.map(c => c.related), [
    { state: 'unavailable', id: first },
    { state: 'unavailable', id: absent },
  ])
  assert.deepEqual(event.children[1]!.children, [])
  assert.deepEqual(await week.first(), event)
  assert.deepEqual((await base.limit(1, 1).includeMany(path).first())?.children, [])
  assert.equal(await base.limit(0).includeMany(path).first(), undefined)
  assert.deepEqual((await base.includeMany(relations.days.pattern).all()).map(r => r.children.length), [2, 0])
  const loaded = await mine.request(tx => tx.from(days).where({ id: day.id }).includeMany(crew).first()).get()
  assert.deepEqual(loaded, event.children[0])
  const live = week.watchFirst()
  let events = 0
  const stop = live.subscribe(() => events++)
  t.after(stop)
  await until(() => events === 1)
  assert.strictEqual(base.limit(1).includeMany(path).watchFirst().current, live.current)
  assert.equal(other.from(patterns).includeMany(path).watchFirst().current.state, 'loading')
  await other.from(coworkers).where({ id: first }).delete()
  await mine.insert(coworkers, { id: first, name: 'Ada' })
  await until(() => events === 2)
  assert.ok(live.current.state === 'ready')
  const person = live.current.value!.children[0]!.children[0]!.related
  assert.equal(person.state === 'loaded' && person.value.name, 'Ada')
  await mine.from(assignments).where({ coworker: absent }).delete()
  await until(() => events === 3)
  assert.equal(live.current.value!.children[0]!.children.length, 1)
  stop()
  // @ts-expect-error a day points at a pattern, not a coworker
  assert.throws(() => mine.from(coworkers).includeMany(relations.days.pattern), /reference to/)
  if (false) {
    // @ts-expect-error the second edge must start on assignments
    relations.assignments.day.including(relations.days.pattern)
    // @ts-expect-error use a reference to days after the pattern
    relations.days.pattern.includingMany(relations.assignments.coworker)
  }
})
