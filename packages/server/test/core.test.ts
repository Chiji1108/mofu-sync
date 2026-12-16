import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Events } from '../src/events.ts'
import { Core, Rejected, type Changes, type Connection, type Entry, type Operation, type Options, type Page } from '../src/index.ts'
import { nodeSql } from './node.ts'

// What the model has no part of: the app's tables and their constraints, writes that join one transaction, and who is
// told of each change.

const definition = {
  actor: 'workspace',
  tables: [{
    name: 'tasks', key: ['id'], paged: false,
    columns: [
      { name: 'id', type: 'text' as const, nullable: false, representation: 'value' as const },
      { name: 'title', type: 'text' as const, nullable: false, representation: 'value' as const },
      { name: 'state', type: 'text' as const, nullable: false, representation: 'value' as const },
      { name: 'votes', type: 'integer' as const, nullable: false, representation: 'counter' as const },
    ],
  }],
}
const make = (more: Partial<Options> = {}, changed?: (e: Entry, core: Core) => void) => {
  const db = new DatabaseSync(':memory:')
  db.exec(`create table tasks (id text primary key not null, title text not null check (title <> ''), state text not null default 'open', votes integer not null default 0)`)
  db.exec('create table jobs (about text not null)')
  const sql = nodeSql(db)
  const awake = () => {
    let core!: Core
    const events = changed && new Events({ sql, core: () => core, changed: (e) => changed(e, core), failed: () => {} })
    core = new Core({ sql, manifest: definition, newActorId: () => 'actor', now: () => 0, extension: events?.told, ...more })
    core.start(1)
    events?.start()
    return { core, events }
  }
  const count = (table: string) => db.prepare(`select count(*) as n from ${table}`).get()!.n as number
  return { db, sql, awake, count, ...awake() }
}
const connect = (core: Core, client: string, cursor: number | null = null) => {
  const sent: string[] = []
  const line: Connection = { client, identity: 'alice', place: null, send: (m) => void sent.push(m), close: () => {} }
  core.hello(line, { type: 'hello', contract: '', client, account: 'alice', actor: cursor === null ? null : 'actor', cursor, syncedIdentity: 'alice' })
  const read = () => sent.splice(0).map((m) => JSON.parse(m)).filter((m) => m.type === 'changes') as Changes[]
  return { line, read, sent }
}
const insert = (seq: number, id: string, values: object): Operation => ({ seq, table: 'tasks', key: [id], gen: `g${seq}`, kind: 'insert', values: { id, ...values }, seen: 0 })

test('a column a device does not send has the default of the table, and the others are told what it is', () => {
  const { core } = make()
  const [a, b] = [connect(core, 'a'), connect(core, 'b')]
  a.read(), b.read()
  core.push(a.line, { type: 'push', batch: 1, ops: [insert(1, 't', { title: 'Buy milk' })] })
  assert.deepEqual(a.read()[0]!.results, [[1, 'applied']])
  assert.deepEqual((b.read()[0]!.changes[0] as { values: object }).values, { id: 't', title: 'Buy milk', state: 'open', votes: 0 })
})

test('what a constraint of the table refuses is rejected, and the rest of the batch stands', () => {
  const { core, count } = make()
  const a = connect(core, 'a')
  a.read()
  core.push(a.line, { type: 'push', batch: 3, ops: [insert(1, 't', { title: '' }), insert(2, 'u', { title: 'Two' }), { seq: 3, table: 'tasks', key: ['u'], gen: 'g2', kind: 'update', values: { title: { value: '', base: 0 } } }] })
  assert.deepEqual(a.read()[0]!.results!.map(([, r]) => r), ['rejected', 'applied', 'rejected'])
  assert.deepEqual([count('tasks'), core.version], [1, 1])
})

test('one update of several columns: one refused does not hold the others back, and the check is given what stands', () => {
  const asked: unknown[] = []
  const { core } = make({ resolutions: { tasks: { state: ({ conflict }) => (conflict ? new Rejected('late') : 'done') } }, check: (w) => void asked.push(w.after) })
  core.insert('tasks', { id: 't', title: 'One', state: 'open', votes: 0 }, 'g')
  const a = connect(core, 'a')
  a.read()
  core.push(a.line, { type: 'push', batch: 1, ops: [{ seq: 1, table: 'tasks', key: ['t'], gen: 'g', kind: 'update', values: { title: { value: 'Two', base: 1 }, state: { value: 'closed', base: 0 } }, amounts: { votes: { amount: 2 } } }] })
  const m = a.read()[0]!
  assert.deepEqual(m.results, [[1, 'applied']])
  assert.deepEqual(asked, [{ id: 't', title: 'Two', state: 'open', votes: 2 }])
  assert.deepEqual(m.changes, [{ table: 'tasks', key: ['t'], gen: 'g', kind: 'update', values: { title: 'Two', votes: 2 }, versions: { title: 2 } }])
})

test('writes of the app are one transaction: where it throws none is kept, and no device hears', () => {
  const { core, count } = make()
  const a = connect(core, 'a')
  a.read()
  assert.throws(() => core.transaction(() => {
    core.insert('tasks', { id: 't', title: 'One' }, 'g')
    throw new Error('no')
  }), /no/)
  assert.deepEqual([core.version, count('tasks'), a.read()], [0, 0, []])
  core.transaction(() => {
    for (let i = 0; i < 3; i++) core.insert('tasks', { id: `t${i}`, title: 'One' }, `g${i}`)
    core.delete('tasks', ['t1'])
  })
  const [m, ...rest] = a.read()
  assert.deepEqual([m!.changes.map((c) => c.key[0]), m!.version, rest], [['t0', 't2'], 4, []])
})

test('a table that had rows before it was synced stops the actor', () => {
  const db = new DatabaseSync(':memory:')
  db.exec("create table tasks (id text primary key not null, title text not null, state text not null, votes integer not null); insert into tasks values ('t', 'One', 'open', 0)")
  assert.throws(() => new Core({ sql: nodeSql(db), manifest: definition, newActorId: () => 'actor', now: () => 0 }).start(1), /has rows from before/)
})

test('`changed` is told in the transaction, what it writes is kept with the change, and nothing else is written', () => {
  const told: Entry[] = []
  const { core, db, count } = make({}, (e) => {
    told.push(e)
    for (const c of e.changes) if (c.kind === 'insert') db.prepare('insert into jobs values (?)').run(c.row.title as string)
  })
  core.insert('tasks', { id: 't', title: 'One' }, 'g')
  core.update('tasks', ['t'], { title: 'Two' })
  core.delete('tasks', ['t'])
  assert.deepEqual(told.map((e) => [e.after, e.version, e.changes.map((c) => c.kind)]), [[0, 1, ['insert']], [1, 2, ['update']], [2, 3, ['delete']]])
  assert.deepEqual((told[1]!.changes[0] as { was: object }).was, { title: 'One' })
  assert.deepEqual([count('jobs'), count('mofu_events')], [1, 0])
  assert.throws(() => core.transaction(() => {
    core.insert('tasks', { id: 'u', title: 'Three' }, 'h')
    throw new Error('no')
  }))
  assert.equal(count('jobs'), 1)
})

test('where `changed` throws the change stands, its own writes do not, and it is told all of it later, in order', () => {
  let broken = true
  const told: string[] = []
  const { core, events, awake, count, db } = make({}, (e, core) => {
    db.prepare('insert into jobs values (?)').run('something')
    // What it wrote to a synced table is undone too.
    if (broken) core.insert('tasks', { id: `note ${e.version}`, title: 'note' }, 'n')
    if (broken) throw new Error('a mistake of the app')
    told.push(...e.changes.map((c) => `${c.version} ${c.row.title}`))
  })
  for (let i = 1; i <= 3; i++) core.insert('tasks', { id: `t${i}`, title: `${i}` }, `g${i}`)
  assert.deepEqual([core.version, count('tasks'), count('jobs'), count('mofu_events')], [3, 3, 0, 3])
  events!.drain()
  assert.equal(count('mofu_events'), 3)
  // The actor stops; the app is mended.
  broken = false
  const next = awake()
  next.core.insert('tasks', { id: 't4', title: '4' }, 'g4')
  assert.deepEqual([told, count('mofu_events')], [[], 4])
  next.events!.drain()
  assert.deepEqual([told, count('mofu_events'), count('jobs')], [['1 1', '2 2', '3 3', '4 4'], 0, 4])
  next.core.insert('tasks', { id: 't5', title: '5' }, 'g5')
  assert.deepEqual([told.at(-1), count('mofu_events')], ['5 5', 0])
})

test('what `changed` writes to a synced table joins the transaction, reaches the devices with it, and is told next', () => {
  const told: string[][] = []
  const { core } = make({}, (e, core) => {
    told.push(e.changes.map((c) => c.row.id as string))
    for (const c of e.changes) if (c.kind === 'insert' && c.row.title === 'One') core.insert('tasks', { id: `${c.row.id}-next`, title: 'Next' }, `${c.row.id}n`)
  })
  const a = connect(core, 'a')
  a.read()
  core.insert('tasks', { id: 't', title: 'One' }, 'g')
  assert.deepEqual(told, [['t'], ['t-next']])
  assert.deepEqual(a.read().map((m) => m.changes.map((c) => c.key[0])), [['t', 't-next']])
})

test('a large transaction is told and sent in parts, and each part follows the one before', () => {
  const told: Entry[] = []
  const { core } = make({ partBytes: 10_000 }, (e) => void told.push(structuredClone(e)))
  const a = connect(core, 'a')
  a.read()
  core.transaction(() => {
    for (let i = 0; i < 1000; i++) core.insert('tasks', { id: `t${i}`, title: 'x'.repeat(50) }, `g${i}`)
  })
  assert.ok(told.length > 10)
  told.forEach((e, i) => assert.deepEqual([e.after, e.changes[0]!.version, e.changes.at(-1)!.version], [told[i - 1]?.version ?? 0, e.after + 1, e.version]))
  assert.equal(told.at(-1)!.version, 1000)
  const parts = a.read()
  assert.equal(parts.length, 1, 'the next is sent when it is asked for')
  while (a.line.place) core.next(a.line), parts.push(...a.read())
  assert.ok(parts.length > 10)
  assert.deepEqual(parts.map((m) => !!m.more), parts.map((_, i) => i < parts.length - 1))
  assert.equal(new Set(parts.flatMap((m) => m.changes.map((c) => c.key[0]))).size, 1000)
})

test('tombstones expire, and a device from before them takes the actor whole', () => {
  let now = 0
  const { core, count } = make({ now: () => now })
  for (let i = 0; i < 4; i++) {
    now = i * 10
    core.insert('tasks', { id: 't', title: 'One' }, `g${i}`)
    core.delete('tasks', ['t'])
  }
  assert.equal(count('mofu_tombstones'), 4)
  core.expire(20)
  assert.equal(count('mofu_tombstones'), 2)
  const full = (cursor: number) => JSON.parse(connect(core, `c${cursor}`, cursor).sent[0]!).fullResync
  assert.deepEqual([full(3), full(4), full(8)], [true, false, false])
})

test('sent in parts while others go on writing, a device comes to what the actor holds', () => {
  let seed = 7
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n
  for (let run = 0; run < 300; run++) {
    const { core } = make({ partBytes: 400, check: () => (random(4) ? undefined : { exclude: ['bob'] }) })
    const rows = new Set<string>()
    let gen = 0
    const write = () => {
      const id = `t${random(12)}`
      if (!rows.has(id)) core.insert('tasks', { id, title: 'One', state: 'open', votes: 0 }, `g${++gen}`, random(4) ? {} : { exclude: ['alice'] }), rows.add(id)
      else if (random(4) === 0) core.delete('tasks', [id]), rows.delete(id)
      else if (random(5) === 0) core.restartColumns('tasks', [id], { title: `${random(100)}` })
      else core.update('tasks', [id], random(2) ? { title: `${random(100)}` } : { state: `${random(100)}` }, random(3) ? {} : { votes: 1 })
    }
    type Held = { gen: string; values: object; versions: Record<string, number> }
    const held = new Map<string, Held>()
    const take = (m: Changes) => {
      for (const c of m.changes) {
        const key = c.key[0] as string
        if (c.kind === 'delete') held.delete(key)
        else if (c.kind === 'insert') held.set(key, { gen: c.gen, values: c.values, versions: { ...c.versions } })
        else {
          const row = held.get(key)!
          assert.equal(row.gen, c.gen)
          held.set(key, { gen: c.gen, values: { ...row.values, ...c.values }, versions: { ...row.versions, ...c.versions } })
        }
      }
    }
    let cursor: number | null = null
    for (let visit = 0; visit < 3; visit++) {
      for (let i = random(20); i > 0; i--) write()
      if (random(3) === 0) core.expire(Infinity)
      const a = connect(core, 'a', cursor)
      if (JSON.parse(a.sent[0]!).fullResync) held.clear()
      const inbox: Changes[] = []
      for (let done = false; !done; ) {
        inbox.push(...a.read())
        const m = inbox.shift()
        take(m!)
        done = !m!.more && m!.version === core.version
        cursor = m!.version
        if (done) break
        for (let i = random(3); i > 0; i--) write()
        if (m!.more) assert.deepEqual([...inbox, ...a.read()], [], 'nothing else is sent meanwhile')
        if (m!.more) core.next(a.line)
      }
      const now = [...core.changes(null)].flatMap(({ change: c, visibility }) => (c.kind === 'insert' && visibility === null ? [[c.key[0], { gen: c.gen, values: c.values, versions: c.versions ?? {} }] as const] : []))
      assert.equal(cursor, core.version)
      assert.deepEqual(new Map([...held].sort()), new Map([...now].sort() as [string, Held][]))
      core.closed(a.line)
    }
  }
})

test('a delete is remembered while a device is still to be told of it, and no longer than that one may take', () => {
  let now = 0
  const { core, count } = make({ partBytes: 100, partTimeout: 100, now: () => now })
  for (let i = 0; i < 5; i++) core.insert('tasks', { id: `t${i}`, title: 'One' }, `g${i}`)
  const { version } = core
  for (let i = 1; i < 5; i++) core.update('tasks', [`t${i}`], { title: 'Two' })
  core.delete('tasks', ['t0'])
  let closed = false
  const a = connect(core, 'a', version)
  a.line.close = () => void (closed = true)
  now = 99
  core.lapse(), core.expire(now)
  assert.deepEqual([closed, core.lapses, count('mofu_tombstones')], [false, 100, 1])
  now = 100
  core.lapse(), core.expire(now)
  assert.deepEqual([closed, core.lapses, count('mofu_tombstones'), count('mofu_copies')], [true, undefined, 0, 0])
  // It was away for longer than deletes are remembered: it takes everything.
  assert.equal(JSON.parse(connect(core, 'a', version).sent[0]!).fullResync, true)
})

test('an async function is refused before it begins, as a transaction, inside one, and as `changed`', async () => {
  const { core, count } = make()
  const a = connect(core, 'a')
  a.read()
  const write = async () => {
    core.insert('tasks', { id: 'before', title: 'One' }, 'g1')
    await null
    core.insert('tasks', { id: 'after', title: 'Two' }, 'g2')
  }
  // @ts-expect-error its type is refused
  assert.throws(() => core.transaction(write), /asynchronous/)
  assert.throws(() => core.transaction(() => {
    core.insert('tasks', { id: 'outer', title: 'Outer' }, 'g3')
    // @ts-expect-error its type is refused
    core.transaction(write)
  }), /asynchronous/)
  await new Promise((r) => setImmediate(r))
  assert.deepEqual([count('tasks'), core.version, a.read()], [0, 0, []])

  let begun = false
  const other = make()
  const failed: unknown[] = []
  // @ts-expect-error its type is refused
  const events = new Events({ sql: other.sql, core: () => other.core, changed: async () => void (begun = true), failed: (e) => failed.push(e) })
  events.start()
  other.core.transaction(() => events.told({ epoch: 1, after: 0, version: 1, changes: [] }))
  assert.deepEqual([begun, failed.length, events.waits], [false, 1, true])
})

test('a function that gives back a promise is refused too: what it did is undone, and a change `changed` was told of stands', () => {
  const { core, count } = make({}, (() => Promise.reject(new Error('later'))) as () => any)
  assert.throws(() => core.transaction((() => {
    core.insert('tasks', { id: 't', title: 'One' }, 'g')
    return Promise.reject(new Error('later'))
  }) as () => any), /asynchronous/)
  assert.equal(count('tasks'), 0)
  core.insert('tasks', { id: 't', title: 'One' }, 'g')
  assert.deepEqual([count('tasks'), count('mofu_events')], [1, 1])
})

test('an asynchronous check lets nothing through', () => {
  for (const check of [async () => new Rejected('no'), () => Promise.resolve(new Rejected('no'))] as (() => any)[]) {
    const { core, count } = make({ check })
    const a = connect(core, 'a')
    assert.throws(() => core.push(a.line, { type: 'push', batch: 1, ops: [insert(1, 't', { title: 'One' })] }), /asynchronous/)
    assert.equal(count('tasks'), 0)
  }
})

test('a batch is said to have taken the versions of its own operations, at once and after a reconnect, and not those of `changed`', () => {
  const { core } = make({}, (e, core) => {
    for (const c of e.changes) if (c.kind === 'insert') core.update('tasks', [c.row.id!], { title: 'From the server' })
  })
  const a = connect(core, 'a')
  a.read()
  core.push(a.line, { type: 'push', batch: 1, ops: [insert(1, 't', { title: 'One' })] })
  const [live] = a.read()
  assert.deepEqual([live!.version, live!.batch], [2, { number: 1, after: 0, version: 1 }])
  assert.deepEqual(connect(core, 'a', 0).read()[0]!.batch, live!.batch)
})

test('a write undone while a device is being sent parts leaves no copy, and what the copies take is counted as it was', () => {
  const { core, db, events } = make({ partBytes: 100 }, (_, c) => {
    c.update('tasks', ['t4'], { title: 'written by the app' })
    throw new Error('a mistake of the app')
  })
  core.transaction(() => {
    for (let i = 0; i < 5; i++) core.insert('tasks', { id: `t${i}`, title: '日本語' }, `g${i}`)
  })
  const a = connect(core, 'a')
  const kept = () => [(core as unknown as { copies: { bytes: number } }).copies.bytes, db.prepare('select count(*) as n, coalesce(sum(length(cast(row as blob))), 0) as bytes from mofu_copies').get()] as [number, { n: number; bytes: number }]
  assert.throws(() => core.transaction(() => {
    core.update('tasks', ['t3'], { title: '👩‍💻' })
    throw new Error('the app throws')
  }))
  assert.deepEqual([kept()[0], kept()[1].n], [0, 0])
  // Here what `changed` did is undone, and the write itself stands.
  core.update('tasks', ['t3'], { title: '👩‍💻' })
  events!.drain()
  assert.deepEqual([kept()[0], kept()[1].n], [kept()[1].bytes, 1])
  const rows = []
  for (let m = a.read(); ; m = a.read()) {
    rows.push(...m[0]!.changes.map((c) => (c.kind === 'delete' ? null : c.values!.title)))
    if (!m[0]!.more) break
    core.next(a.line)
  }
  assert.deepEqual(rows, Array(5).fill('日本語'))
  assert.deepEqual([kept()[0], kept()[1].n], [0, 0])
})

// ---- partitions and pages ----

const column = (name: string, type: 'text' | 'integer') => ({ name, type, nullable: false, representation: 'value' as const })
const chat = { actor: 'workspace', tables: [{ name: 'lines', key: ['id'], partitionBy: 'room', paged: true, columns: [column('id', 'text'), column('room', 'text'), column('body', 'text')] }] }
const lines = (more: Partial<Options> = {}) => {
  const db = new DatabaseSync(':memory:')
  db.exec('create table lines (id text primary key not null, room text not null, body text not null)')
  const core = new Core({ sql: nodeSql(db), manifest: chat, newActorId: () => 'actor', now: () => 0, ...more })
  core.start(1)
  const say = (id: string, room: string, body = '') => core.insert('lines', { id, room, body }, `g${id}`)
  const ask = (c: ReturnType<typeof connect>, what: { partition: string; before?: number } | { keys: string[][] }) => {
    c.sent.splice(0)
    core.ask(c.line, { type: 'ask', request: 7, table: 'lines', ...what })
    return c.sent.splice(0).map((m) => JSON.parse(m) as Page)[0]
  }
  return { db, core, say, ask }
}

test('a row stays in its partition: what would move it is rejected, and what names the partition it is in is applied', () => {
  const { db, core, say } = lines()
  say('a', 'x')
  const c = connect(core, 'c')
  c.read()
  const at = { table: 'lines', key: ['a'] }
  const [base, gen] = [1, 'ga']
  core.push(c.line, { type: 'push', batch: 4, ops: [
    { ...at, seq: 1, gen, kind: 'update', values: { room: { value: 'y', base }, body: { value: 'moved', base } } },
    { ...at, seq: 2, gen, kind: 'update', values: { room: { value: 'x', base }, body: { value: 'stays', base } } },
    { ...at, seq: 3, gen: 'other', kind: 'insert', values: { id: 'a', room: 'y', body: 'moved' }, seen: 1 },
    { ...at, seq: 4, gen: 'other', kind: 'insert', values: { id: 'a', room: 'x', body: 'one row' }, seen: 1 },
  ] })
  assert.deepEqual(c.read()[0]!.results!.map(([, result]) => result), ['rejected', 'applied', 'rejected', 'applied'])
  assert.deepEqual({ ...db.prepare('select room, body from lines').get() }, { room: 'x', body: 'one row' })
  assert.throws(() => core.update('lines', ['a'], { room: 'y' }), /stays where it was made/)
  assert.throws(() => core.restartColumns('lines', ['a'], { room: 'y' }))
})

test('a page is no larger than a message, and has a row however large that is', () => {
  const { core, say, ask } = lines({ partBytes: 1000 })
  for (const [id, n] of [['a', 10], ['b', 400], ['c', 400], ['d', 5000], ['e', 10]] as const) say(id, 'x', 'z'.repeat(n))
  const c = connect(core, 'c')
  const got: string[][] = []
  for (let before: number | undefined, i = 0; before !== 0 && i < 9; i++) {
    const page = ask(c, { partition: 'x', ...(before !== undefined && { before }) })!
    got.push(page.rows.map((r) => r.key[0] as string))
    before = page.ranges[0]!.after
  }
  assert.deepEqual(got, [['e'], ['d'], ['c'], ['b', 'a']])
  // Asked for by key, those that do not fit are neither there nor gone.
  const page = ask(c, { keys: [['b'], ['none'], ['c'], ['d'], ['a']] })!
  assert.deepEqual([page.rows.map((r) => r.key[0]), page.gone], [['b'], [['none']]])
})

test('a page is read by an index, a device that is being sent parts has it as of now, and one that has another socket has none', () => {
  const { db, core, say, ask } = lines({ partBytes: 100 })
  const c = connect(core, 'c')
  for (let i = 0; i < 5; i++) say(`l${i}`, 'x')
  const plan = db.prepare('explain query plan select * from lines where room = ? and _mofu_arrival <= ? order by _mofu_arrival desc').all('x', 9).map((r) => r.detail)
  assert.deepEqual(plan, ['SEARCH lines USING INDEX _mofu_lines_arrival (room=? AND _mofu_arrival<?)'])
  assert.equal(ask(c, { partition: 'x' })!.rows.length, 1)
  core.transaction(() => ['a', 'b', 'c'].forEach((id) => say(id, 'y')))
  assert.ok(c.line.place)
  assert.equal(ask(c, { partition: 'x' })!.version, core.version)
  for (let i = 0; c.line.place && i < 9; i++) core.next(c.line)
  assert.equal(ask(c, { partition: 'x' })!.version, core.version)
  const newer = db.prepare('explain query plan select * from lines where room = ? and _mofu_arrival > ? order by _mofu_arrival').all('x', 9).map((r) => r.detail)
  assert.deepEqual(newer, ['SEARCH lines USING INDEX _mofu_lines_arrival (room=? AND _mofu_arrival>?)'])
  const ranges = (what: object) => ask(c, { partition: 'x', ...what })!.ranges.map((r) => [r.after, r.through])
  // A page of one row of the five, which are at 1 to 5; the head reaches the present, and nothing is after the present.
  assert.deepEqual([ranges({ after: 2 }), ranges({ after: 4 }), ranges({ after: 99 }), ranges({ before: 99 })], [[[2, 3]], [[4, undefined]], [[core.version, undefined]], [[4, undefined]]])
  const again = connect(core, 'c')
  assert.equal(ask(c, { partition: 'x' }), undefined)
  assert.ok(ask(again, { partition: 'x' }))
})
