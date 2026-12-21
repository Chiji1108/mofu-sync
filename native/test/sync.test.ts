import assert from 'node:assert/strict'
import { test } from 'node:test'
import { database, device, install, schema } from './sql.ts'

const task = { table: 'tasks', key: ['a'], gen: 'abcdef0102030405' }
const values = { id: 'a', title: 'first', score: 1, done: 0, tags: '["x"]', details: '{"a":1}', data: '0001ff' }
const insert = { ...task, kind: 'insert', arrival: 1, values }
const update = (values: any) => ({ ...task, kind: 'update', values })
const note = {
  table: 'notes',
  key: ['a', 'ja'],
  gen: 'ffeeddccbbaa9988',
  kind: 'insert',
  arrival: 2,
  values: { id: 'a', locale: 'ja', content: 'child' },
}

test('snapshot, delta, offline edits over someone else’s edit, replay, durable outcome', () => {
  const { db, hello, push, full, receive } = device(database())
  full([insert, note], 2)
  assert.equal(hello().cursor, 2)
  const row = () => db.prepare('select *,hex(data) as bytes from tasks').get()!
  assert.equal(row().bytes, '0001FF')
  assert.equal(push(), undefined)
  receive([{ ...update({ title: 'second', data: null }), versions: { title: 3 } }], 3)
  assert.equal(row().title, 'second')
  assert.equal(row().data, null)
  db.exec(`update tasks set title='mine',score=score+3, tags='["y"]', details='{"ok":true,"null":null}', draft='keep'`)
  const batch = push()
  assert.equal(batch.ops[0].values.title.base, 3)
  db.exec('update tasks set score=score+5')
  assert.deepEqual(push(), batch)
  receive([update({ title: 'third', score: 10, tags: '["x","z"]', details: '{"a":1,"n":42}' })], 4)
  assert.equal(row().title, 'mine')
  assert.equal(row().score, 18)
  assert.deepEqual(JSON.parse(row().tags as string), ['z', 'y'])
  assert.deepEqual(JSON.parse(row().details as string), { n: 42, ok: true, null: null })
  assert.equal(row().draft, 'keep')
  receive([], 4, { batch: { number: batch.batch, after: 4, version: 4 }, results: [[batch.batch, 'rejected', 'reason']] })
  assert.equal(row().score, 15)
  assert.equal(row().title, 'third')
  const second = push()
  assert.deepEqual(second.own, [[4, 4, 2]])
  const outcome = JSON.parse(db.prepare('select outcome from mofu_outcomes').get()!.outcome as string)
  assert.equal(outcome.reason, 'reason')
  assert.equal(outcome.values.title, 'mine')
  receive([update({ score: 15 })], 5, {
    batch: { number: second.batch, after: 4, version: 5 },
    results: [[second.batch, 'applied']],
  })
  assert.equal(push(), undefined)
  assert.equal(row().score, 15)
  assert.equal(db.prepare('select pending from mofu_rows where "table"=\'tasks\'').get()!.pending, null)
  assert.throws(() => receive([{ ...update({ title: 'no' }), gen: 'other' }], 6), /out of step/)
  assert.equal(hello().cursor, 5)
  receive([{ ...task, kind: 'delete' }], 6)
  assert.equal(row(), undefined)
  assert.equal(db.prepare('select * from notes').get(), undefined)
})
test('a local insert survives first sync and coalesces, delete hides confirmed children', () => {
  const { db, full, push, receive } = device(database())
  db.exec(`insert into tasks(workspace,id,title,score) values('w','a','mine',3)`)
  full([insert, note], 2)
  assert.equal(db.prepare('select * from tasks').get()!.score, 4)
  assert.equal(db.prepare('select * from notes').get()!.content, 'child')
  const op = push().ops[0]
  receive([{ ...update({ title: 'mine', score: 4 }), gens: [op.gen] }], 3, {
    batch: { number: 1, after: 2, version: 3 },
    results: [[1, 'applied']],
  })
  db.exec('delete from tasks')
  receive([update({ score: 5 })], 4)
  assert.equal(db.prepare('select * from tasks').get(), undefined)
  assert.equal(db.prepare('select * from notes').get(), undefined)
  receive([], 4, { batch: { number: push().batch, after: 4, version: 4 }, results: [[2, 'rejected']] })
  assert.equal(db.prepare('select * from tasks').get()!.score, 5)
  assert.equal(db.prepare('select * from notes').get()!.content, 'child')
})
test('page ranges merge, new rows enter at the open end only', () => {
  const x = database()
  x.plans = install(x.db, { ...schema, tables: schema.tables.map((t) => ({ ...t, paged: t.name === 'tasks' })) })
  const { db, full, advance, receive } = device(x)
  full([], 10)
  const ranges = () => JSON.parse(db.prepare('select ranges from mofu_partitions').get()!.ranges as string)
  const page = (after: number, through?: number) =>
    advance('page', [], { version: 10, table: 'tasks', ranges: [{ partition: null, after, through }] })
  page(9)
  page(0, 4)
  page(3, 7)
  assert.deepEqual(ranges(), [
    [0, 7],
    [9, null],
  ])
  page(7, 9)
  assert.deepEqual(ranges(), [[0, null]])
  receive([{ ...insert, arrival: 11 }], 11)
  assert.equal(db.prepare('select title from tasks').get()!.title, 'first')
})

test('composite keys stay in declared order even when an automatic covering index would return alphabetical order', () => {
  const data = database()
  const { db } = data
  db.exec(
    'create table reactions(workspace text, "comment" text not null, author text not null, emoji text not null, primary key("comment",author))',
  )
  const t = {
    name: 'reactions',
    key: ['comment', 'author'],
    columns: ['author', 'emoji', 'comment'].map((name) => ({ name, type: 'text', representation: 'value', nullable: false })),
    paged: false,
  }
  const plans = install(db, { actor: 'workspace', tables: [t] })
  const client = device({ db, plans })
  db.exec("insert into reactions values('w','c','alice','x')")
  client.full([], 0)
  const op = client.push().ops[0]
  assert.deepEqual(op.key, ['c', 'alice'])
  client.receive([{ ...op, arrival: 1 }], 1, { batch: { number: 1, after: 0, version: 1 }, results: [[1, 'applied']] })
  assert.deepEqual(
    [...db.prepare('select * from reactions').all()].map((r) => ({ ...r })),
    [{ workspace: 'w', comment: 'c', author: 'alice', emoji: 'x' }],
  )
  client.receive([{ kind: 'delete', key: op.key, table: t.name, gen: op.gen }], 2)
  assert.equal(db.prepare('select * from reactions').get(), undefined)
})

test('native snapshots, deltas and cascades isolate identical keys under NOCASE owner and key columns', () => {
  const original = database()
  const { db } = original
  db.exec(`
    DROP TABLE tasks;
    DROP TABLE notes;
    CREATE TABLE tasks (
      workspace TEXT COLLATE NOCASE NOT NULL, id TEXT COLLATE NOCASE NOT NULL, title TEXT COLLATE NOCASE NOT NULL,
      done INTEGER NOT NULL DEFAULT 0, score INTEGER NOT NULL DEFAULT 0, tags TEXT NOT NULL DEFAULT '[]',
      details TEXT NOT NULL DEFAULT '{}', data BLOB, draft TEXT,
      PRIMARY KEY(workspace COLLATE BINARY, id COLLATE BINARY)
    );
    CREATE TABLE notes (
      workspace TEXT COLLATE NOCASE NOT NULL, id TEXT COLLATE NOCASE NOT NULL, locale TEXT NOT NULL, content TEXT NOT NULL,
      PRIMARY KEY(workspace COLLATE BINARY, id COLLATE BINARY, locale)
    );
  `)
  const plans = install(db, schema)
  const home = device({ db, plans }, 'workspace/home')
  const other = device({ db, plans }, 'workspace/HOME')
  home.full([insert, note], 2)
  other.full([{ ...insert, values: { ...values, title: 'other' } }, note], 2)
  const titles = () => db.prepare('SELECT title FROM tasks ORDER BY workspace COLLATE BINARY').all().map(r => r.title)
  assert.deepEqual(titles(), ['other', 'first'])
  assert.throws(() => db.exec("UPDATE tasks SET workspace='Home'"), /cannot change/)
  assert.throws(() => db.exec("UPDATE tasks SET id='A'"), /cannot change/)
  home.receive([{ ...update({ title: 'second' }), versions: { title: 3 } }], 3)
  assert.deepEqual(titles(), ['other', 'second'])
  home.receive([{ ...task, kind: 'delete' }], 4)
  assert.deepEqual(titles(), ['other'])
  assert.deepEqual(db.prepare('SELECT workspace FROM notes').all().map(r => r.workspace), ['HOME'])
  db.exec("UPDATE tasks SET title='OTHER'")
  assert.ok(other.push())
  assert.equal(home.push(), undefined)
  db.close()
})

test('applying remote rows cannot replace a private row or advance its cursor on a local conflict', () => {
  const { db, hello, full, receive } = device(database(':memory:', 'UNIQUE ON CONFLICT REPLACE'))
  db.exec("INSERT INTO tasks(id, title, draft) VALUES('local', 'first', 'private')")
  const before = hello().cursor
  assert.throws(() => full([insert]), /UNIQUE/)
  assert.equal(hello().cursor, before)
  assert.equal(db.prepare("SELECT draft FROM tasks WHERE id='local'").get()?.draft, 'private')
  db.exec("UPDATE tasks SET title='mine' WHERE id='local'")
  full([insert])
  assert.equal(hello().cursor, 1)
  const change = { ...update({ title: 'mine' }), versions: { title: 2 } }
  assert.throws(() => receive([change], 2), /UNIQUE/)
  assert.equal(hello().cursor, 1)
  assert.equal(db.prepare("SELECT title FROM tasks WHERE id='a'").get()?.title, 'first')
  db.exec("UPDATE tasks SET title='kept' WHERE id='local'")
  receive([change], 2)
  assert.equal(hello().cursor, 2)
  assert.equal(db.prepare("SELECT title FROM tasks WHERE id='a'").get()?.title, 'mine')
  assert.equal(db.prepare("SELECT draft FROM tasks WHERE id='local'").get()?.draft, 'private')
  db.close()
})
