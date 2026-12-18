import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import type { Change, Key, Operation, Value } from '@mofu-sync/server'
import { Device, type Session } from '../src/device.ts'
import { OutOfStep } from '../src/rows.ts'
import { definitionOf, nodeDatabase } from './node.ts'

// What an app writes in ways the model has no word for: keys of every type, statements of many rows, conflict clauses.

const col = (name: string, type: 'text' | 'integer' | 'real', nullable = false) => ({ name, type, nullable, representation: 'value' as const })
const table = {
  name: `odd "table's"`, key: ['room', 'at', 'x'], paged: false,
  columns: [col('room', 'text'), col('at', 'integer'), col('x', 'real'), col(`a 'col"`, 'text', true), { ...col('n', 'real'), representation: 'counter' as const }],
}
const make = async (count?: { statements: number }, rowsAtOnce?: number) => {
  const db = new DatabaseSync(':memory:')
  db.exec(`create table "odd ""table's""" ("the actor" text, at integer not null, room text not null, x real not null, "a 'col""" text unique, n real not null default 0, draft text, primary key ("the actor", room, at, x))`)
  const device = new Device(nodeDatabase(() => db, count), { identity: 'me', definitions: [definitionOf([table], 'c', 'the actor')], rowsAtOnce })
  await device.start('me')
  const { session } = await device.open('the actor/w')
  await device.welcome(session, { type: 'welcome', actor: 'a', identity: 'i', version: 0, lastBatch: 0, fullResync: true })
  return { db, device, session }
}
const T = `"odd ""table's"""`
const C = `"a 'col"""`
const ops = (db: DatabaseSync) => db.prepare('select seq, op from mofu_outbox order by seq').all().map((r) => JSON.parse(r.op as string))
const insert = (key: Key, c: Value, n: number, gen: string, arrival: number): Change => ({ table: table.name, kind: 'insert', key, gen, arrival, values: { room: key[0]!, at: key[1]!, x: key[2]!, [`a 'col"`]: c, n } })
let version = 0
const take = (device: Device, session: Session, changes: Change[], more: object = {}) => device.receive(session, { type: 'changes', changes, version: ++version, caughtUp: true, ...more })

test('a key of several columns and types is the same key to the triggers and to what is received', async () => {
  const { db, device, session } = await make()
  const keys: Key[] = [['a', 1, 1], [`it's, "b"`, -5, 0.1], ['日本語\n', 2 ** 53 - 1, 1e300], ['', 0, -2.5]]
  await take(device, session, keys.map((k, i) => insert(k, `${i}`, i, `g${i}`, i + 1)))
  assert.equal(ops(db).length, 0, 'what Mofu writes is not recorded')
  db.exec(`update ${T} set n = n + 0.5, draft = 'kept'`)
  assert.deepEqual(ops(db).map((o) => [o.key, o.gen, o.amounts.n.amount]).sort(), keys.map((k, i) => [k, `g${i}`, 0.5]).sort())
  assert.equal(db.prepare('select count(*) as n from mofu_rows').get()!.n, keys.length)
  const push = (await device.push(session))!
  const after = version
  await take(device, session, keys.map((key, i): Change => ({ table: table.name, kind: 'update', key, gen: `g${i}`, values: { n: i + 0.5 } })), { after, batch: { number: push.batch, after, version: after + 1 }, results: push.ops.map((o: Operation) => [o.seq, 'applied']) })
  assert.deepEqual(db.prepare(`select n, draft from ${T} order by n`).all().map((r) => [r.n, r.draft]), [0.5, 1.5, 2.5, 3.5].map((n) => [n, 'kept']))
  assert.deepEqual([ops(db).length, db.prepare('select count(*) as n from mofu_rows where pending').get()!.n], [0, 0])
})

test('only synced columns that changed are recorded, and a statement may write many rows', async () => {
  const { db } = await make()
  db.exec(`insert into ${T} ("the actor", room, at, x, ${C}) values ('w', 'r', 1, 1, 'a'), ('w', 'r', 2, 1, null), (null, 'r', 3, 1, 'mine')`)
  assert.equal(ops(db).length, 2, 'a row of no actor is the app\'s alone')
  db.exec(`update ${T} set draft = 'x'`)
  db.exec(`update ${T} set n = n, ${C} = ${C}`)
  assert.equal(ops(db).length, 2)
  db.exec(`update ${T} set ${C} = null where at = 1`)
  // Each write says when it was made, by this device's clock.
  const { at, ...last } = ops(db).at(-1)
  assert.ok(Math.abs(at - Date.now()) < 60_000, `${at}`)
  assert.deepEqual(last, { kind: 'update', key: ['r', 1, 1], gen: ops(db)[0].gen, values: { [`a 'col"`]: { value: null, base: 0, on: null } }, amounts: {}, elements: {}, payloads: {} })
  assert.deepEqual(db.prepare('select distinct actor from mofu_rows').all().length, 1)
})

test('a set is written whole, and what is recorded is what the write put in and took out', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`create table lists (id text primary key not null, tags text not null default '[]', w text)`)
  const lists = { name: 'lists', key: ['id'], paged: false, columns: [col('id', 'text'), { ...col('tags', 'text'), representation: 'set' as const }] }
  const device = new Device(nodeDatabase(() => db), { identity: 'me', definitions: [definitionOf([lists], 'c', 'w')] })
  await device.start('me')
  db.exec(`insert into lists values ('l', '["a",1]', 'w')`)
  const written = () => ops(db).at(-1).elements?.tags
  // In another order it is the same set, and no write.
  db.exec(`update lists set tags = '[1,"a"]'`)
  assert.equal(ops(db).length, 1)
  // A text and a number are two elements.
  db.exec(`update lists set tags = '["a","1","b"]'`)
  assert.deepEqual(written(), { added: ['1', 'b'], removed: [1], on: null })
  db.exec(`update lists set tags = '[]'`)
  assert.deepEqual({ ...written(), removed: [...written().removed].sort() }, { added: [], removed: ['1', 'a', 'b'], on: null })
  assert.equal(ops(db).length, 3)
  // What is no JSON is not written.
  assert.throws(() => db.exec(`update lists set tags = 'x'`), /JSON/i)
})

test('a row of the app\'s alone is an insert when it is given to a sync actor', async () => {
  const { db } = await make()
  db.exec(`insert into ${T} (room, at, x, ${C}) values ('r', 1, 1, 'a'); update ${T} set ${C} = 'b'`)
  assert.equal(ops(db).length, 0)
  db.exec(`update ${T} set "the actor" = 'w', n = 2`)
  db.exec(`update ${T} set ${C} = 'c'`)
  assert.deepEqual(ops(db).map((o) => [o.kind, o.values[`a 'col"`].value ?? o.values[`a 'col"`], o.values.n]), [['insert', 'b', 2], ['update', 'c', undefined]])
})

test('an upsert is an insert or an update, whatever the conflict clause', async () => {
  const { db } = await make()
  const upsert = (c: string) => db.exec(`insert into ${T} ("the actor", room, at, x, ${C}) values ('w', 'r', 1, 1, '${c}') on conflict do update set ${C} = excluded.${C}`)
  upsert('a')
  upsert('b')
  db.exec(`insert or ignore into ${T} ("the actor", room, at, x, ${C}) values ('w', 'r', 1, 1, 'c')`)
  db.exec(`update or ignore ${T} set ${C} = 'd'`)
  db.exec(`update or replace ${T} set ${C} = 'e'`)
  assert.deepEqual(ops(db).map((o) => o.kind === 'insert' ? o.values[`a 'col"`] : o.values[`a 'col"`].value), ['a', 'b', 'd', 'e'])
  assert.equal(db.prepare('select count(*) as n from mofu_rows').get()!.n, 1)
})

test('what cannot be recorded is refused, and the app\'s write with it', async () => {
  const { db } = await make()
  db.exec(`insert into ${T} ("the actor", room, at, x, ${C}) values ('w', 'r', 1, 1, 'a'), ('w', 'r', 2, 1, 'b')`)
  const before = JSON.stringify([db.prepare(`select * from ${T}`).all(), ops(db)])
  assert.throws(() => db.exec(`replace into ${T} ("the actor", room, at, x, ${C}) values ('w', 'r', 1, 1, 'c')`), /replaced/)
  assert.throws(() => db.exec(`update ${T} set room = 's' where at = 1`), /key/)
  assert.throws(() => db.exec(`update ${T} set "the actor" = 'v' where at = 1`), /key/)
  assert.equal(JSON.stringify([db.prepare(`select * from ${T}`).all(), ops(db)]), before)
})

test('a write rolled back leaves no record', async () => {
  const { db } = await make()
  db.exec(`begin; insert into ${T} ("the actor", room, at, x) values ('w', 'r', 1, 1); rollback`)
  assert.deepEqual([ops(db).length, db.prepare('select seq from mofu_client').get()!.seq, db.prepare('select count(*) as n from mofu_rows').get()!.n], [0, 0, 0])
})

test('what does not follow on is refused whole', async () => {
  const { db, device, session } = await make()
  await take(device, session, [insert(['r', 1, 1], 'a', 0, 'g', 1)])
  const at = version
  await assert.rejects(take(device, session, [insert(['r', 2, 1], 'b', 0, 'h', 2), insert(['r', 1, 1], 'c', 0, 'i', 3)], { after: at }), OutOfStep)
  assert.deepEqual([db.prepare(`select count(*) as n from ${T}`).get()!.n, db.prepare('select cursor from mofu_actors').get()!.cursor, db.prepare('select quiet from mofu_client').get()!.quiet], [1, at, 0])
})

test('the statements of a message do not grow with its rows', async () => {
  const count = { statements: 0 }
  const { db, device, session } = await make(count)
  const many = (n: number) => Array.from({ length: n }, (_, i) => insert(['r', i, 1], `${i}`, 0, `g${i}`, i + 1))
  count.statements = 0
  const from = performance.now()
  await take(device, session, many(50_000))
  const first = count.statements
  console.log(`50,000 rows: ${first} statements, ${Math.round(performance.now() - from)} ms`)
  // A thousand rows at a time: some statements for each thousand, and none for each row.
  assert.ok(first < 20 + 7 * 50, `${first} statements`)
  assert.equal(db.prepare(`select count(*) as n from ${T}`).get()!.n, 50_000)
})

test('a difference in parts is kept in the database until its last part, and taken in some rows at a time: a row that goes makes room for one that comes before it', async () => {
  const { db, device, session } = await make(undefined, 1)
  const aside = () => db.prepare('select count(*) as n from mofu_aside').get()!.n
  const shown = () => db.prepare(`select at, ${C} as c from ${T} order by at`).all().map((r) => [r.at, r.c])
  await take(device, session, [0, 1, 2, 3, 4].map((i) => insert(['r', i, 1], `${i}`, 0, `g${i}`, i + 1)))
  // All of it again: row 0 is gone, and a new row has what it had in a column that is unique. Row 1 has another value.
  await device.welcome(session, { type: 'welcome', actor: 'a', identity: 'i', version: version, lastBatch: 0, fullResync: true })
  const now = [insert(['r', 9, 1], '0', 0, 'g9', 9), insert(['r', 1, 1], 'one', 0, 'g1', 2), ...[2, 3, 4].map((i) => insert(['r', i, 1], `${i}`, 0, `g${i}`, i + 1))]
  const v = ++version
  for (const [i, c] of now.entries()) {
    const last = i === now.length - 1
    assert.equal(await device.receive(session, { type: 'changes', changes: [c], version: v, caughtUp: true, more: !last }), last)
    assert.deepEqual([aside(), shown().length], last ? [0, 5] : [i + 1, 5], 'nothing is shown of a part')
  }
  assert.deepEqual([shown(), db.prepare('select count(*) as n from mofu_staged').get()!.n], [[[1, 'one'], [2, '2'], [3, '3'], [4, '4'], [9, '0']], 0])

  // A connection that ends between two parts: what it had of the difference is not taken in by the next.
  await device.receive(session, { type: 'changes', changes: [insert(['r', 5, 1], '5', 0, 'g5', 10)], version: v + 1, after: v, caughtUp: true, more: true })
  assert.equal(aside(), 1)
  const next = (await device.open('the actor/w')).session
  assert.equal(aside(), 0)
  await device.welcome(next, { type: 'welcome', actor: 'a', identity: 'i', version: v, lastBatch: 0, fullResync: false })
  version++
  await take(device, next, [insert(['r', 6, 1], '6', 0, 'g6', 11)], { after: v })
  assert.deepEqual(shown().map(([at]) => at), [1, 2, 3, 4, 6, 9])
})

test('rows that name a sync actor before their table was synced would never be sent: it does not open, and nothing is changed', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`create table "odd ""table's""" ("the actor" text, at integer not null, room text not null, x real not null, "a 'col""" text, n real not null default 0, primary key (room, at, x)); insert into ${T} values ('w', 1, 'r', 1, 'a', 0)`)
  const open = () => new Device(nodeDatabase(() => db), { identity: 'me', definitions: [definitionOf([table], 'c', 'the actor')] }).start('me')
  await assert.rejects(open(), /before it was synced/)
  assert.deepEqual([db.prepare(`select name from sqlite_master where name like 'mofu%'`).all(), db.prepare(`select count(*) as n from ${T}`).get()!.n], [[], 1])
  db.exec(`update ${T} set "the actor" = null`)
  await open()
  db.exec(`update ${T} set "the actor" = 'w'`)
  assert.deepEqual(ops(db).map((o) => o.kind), ['insert'])
})

test('a synced row of more than 2,000,000 bytes is refused as the app writes it, counted as the server counts it', async () => {
  const { db } = await make()
  const row = (title: string) => db.exec(`insert into ${T} ("the actor", room, at, x, ${C}) values ('w', '${title}', 1, 1, null)`)
  // Each "é" is two bytes, and the rest of the row 8 + 8 + 8.
  const just = 'é'.repeat((2_000_000 - 24) / 2)
  assert.throws(() => row(`${just}é`), /would be over 2,000,000 bytes/)
  assert.equal(ops(db).length, 0)
  row(just)
  // A column only the device has is not counted.
  db.exec(`update ${T} set draft = '${'x'.repeat(10)}'`)
  assert.throws(() => db.exec(`update ${T} set ${C} = 'x'`), /would be over/)
  assert.deepEqual(ops(db).map((op) => op.kind), ['insert'])
  // Nor a row that is the app's alone.
  db.exec(`insert into ${T} (room, at, x, ${C}) values ('${just}é', 2, 1, null)`)
})

test('a batch is about as large as a message may be, with what its documents send', async () => {
  const longest = { format: 'longest', merge: (held: Uint8Array, arriving: Uint8Array) => (arriving.length > held.length ? arriving : held) }
  const pages = { name: 'pages', key: ['id'], paged: false, columns: [col('id', 'text'), { name: 'notes', type: 'blob' as const, nullable: true, representation: 'payload' as const, format: 'longest' }] }
  const db = new DatabaseSync(':memory:')
  db.exec('create table pages (actor text, id text primary key, notes blob)')
  const device = new Device(nodeDatabase(() => db), { identity: 'me', definitions: [definitionOf([pages], 'c', 'actor')], formats: [longest] })
  await device.start('me')
  const { session } = await device.open('actor/w')
  await device.welcome(session, { type: 'welcome', actor: 'a', identity: 'i', version: 0, lastBatch: 0, fullResync: true })
  const ids = ['p1', 'p2', 'p3']
  await device.receive(session, { type: 'changes', version: 1, caughtUp: true, changes: ids.map((id, i) => ({ table: 'pages', kind: 'insert', key: [id], gen: `g${i}`, arrival: 1, values: { id, notes: null } })) })
  // Each sends 400,000 characters of base64, and has next to nothing in the outbox.
  db.exec(`update pages set notes = randomblob(300000)`)
  // Sent again as it was sent first, though the documents have grown since.
  const first = await device.push(session)
  db.exec(`update pages set notes = randomblob(900000)`)
  session.pushed = false
  assert.deepEqual(await device.push(session), first)
  session.pushed = false
  // The third, not sent yet, is sent with all its document has now; what the first two have since goes after them, each alone.
  assert.deepEqual(await batches(device, session, 1), [2, 1, 1, 1])
})

/** How many operations each batch has, each applied as it comes. */
const batches = async (device: Device, session: Session, version: number) => {
  const sizes: number[] = []
  for (let push, v = version; (push = await device.push(session)) && sizes.length < 9; v++) {
    sizes.push(push.ops.length)
    await device.receive(session, { type: 'changes', after: v, version: v + 1, caughtUp: true, changes: [], batch: { number: push.batch, after: v, version: v + 1 }, results: push.ops.map((op): [number, 'applied'] => [op.seq, 'applied']) })
  }
  return sizes
}

test('a batch is counted in the bytes it is sent in, not in characters', async () => {
  for (const one of ['あ', '😀']) {
    const { db, device, session } = await make()
    // 450,000 bytes of UTF-8 each, and a third as many characters, or half.
    const text = one.repeat(450_000 / new TextEncoder().encode(one).length)
    for (const at of [1, 2, 3]) db.exec(`insert into ${T} ("the actor", room, at, x, ${C}) values ('w', 'r', ${at}, 1, '${at}${text}')`)
    await take(device, session, [])
    assert.deepEqual(await batches(device, session, version), [2, 1], one)
  }
})
