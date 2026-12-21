import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { claim, database, scripts, sql } from './sql.ts'

test('a widget writes with no SDK, with no outbox residue from a rolled-back transaction', (t) => {
  const dir = mkdtempSync(tmpdir() + '/mofu-widget-')
  t.after(() => rmSync(dir, { recursive: true }))
  const file = dir + '/app.db'
  const { db } = database(file)
  db.close()
  const widget = new DatabaseSync(file)
  widget.exec(`BEGIN; INSERT INTO tasks(workspace,id,title) VALUES ('w','will','roll back'); ROLLBACK;`)
  widget.exec(`INSERT INTO tasks(id,title,data) VALUES ('one','first',x'0102ff');
    UPDATE tasks SET workspace='w';
    UPDATE tasks SET draft='local';
    UPDATE tasks SET title='next',score=score+3,tags='["1",1]',details='{"done":true,"n":2,"x":null}';
    UPDATE tasks SET tags='[1,"1"]',details='{"x":null,"n":2.0,"done":true}';
    UPDATE tasks SET score=score-1,tags='["1"]',details='{"done":1}';
    INSERT INTO notes VALUES('w','one','ja','あ');`)
  assert.throws(() => widget.exec("UPDATE tasks SET id='other'"), /cannot change/)
  assert.throws(() => widget.exec('UPDATE tasks SET workspace=null'), /cannot change/)
  assert.throws(() => widget.exec("UPDATE tasks SET tags='[1,1.0]'"), /a set/)
  assert.throws(() => widget.exec("UPDATE tasks SET details='[1]'"), /a map/)
  assert.throws(() => widget.exec("INSERT INTO notes VALUES('w','ghost','ja','wrong')"), /follows/)
  widget.exec("DELETE FROM tasks WHERE id='one'")
  assert.equal(widget.prepare('select * from notes').all().length, 0)
  widget.exec("INSERT INTO tasks(workspace,id,title) VALUES ('w','one','reborn')")
  widget.close()
  const reopened = new DatabaseSync(file)
  const ops = reopened
    .prepare('SELECT op FROM mofu_outbox ORDER BY seq')
    .all()
    .map(({ op }) => {
      assert.ok(typeof op === 'string')
      return JSON.parse(op)
    })
  assert.deepEqual(
    ops.map((o) => o.kind),
    ['insert', 'update', 'update', 'insert', 'delete', 'insert'],
  )
  assert.equal(ops[0].values.data, '0102ff')
  assert.equal(ops[1].values.title.base, 0)
  assert.equal(ops[1].amounts.score.amount, 3)
  assert.deepEqual(ops[1].entries.details.set, { done: true, n: 2, x: null })
  assert.deepEqual(ops[2].elements.tags.removed, [1])
  assert.deepEqual(ops[2].entries.details.set, { done: 1 })
  assert.deepEqual(ops[2].entries.details.removed, ['n', 'x'])
  assert.equal(ops[3].parent, ops[0].gen)
  assert.equal(ops[4].gen, ops[0].gen)
  assert.equal(ops[5].after, ops[0].gen)
  assert.notEqual(ops[5].gen, ops[0].gen)
  assert.equal(reopened.prepare('select seq from mofu_client').get()?.seq, 6)
  reopened.close()
})

test('only an empty file replays a baseline. Adoption checks full DDL even when names overlap', (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const table = 'CREATE TABLE notes (id INTEGER PRIMARY KEY)'
  const trigger = 'CREATE TRIGGER notes AFTER INSERT ON notes BEGIN SELECT 1; END'
  const baseline = JSON.stringify([table, trigger].map((sql) => ({ name: 'notes', sql })))
  for (const statement of scripts('catalog')) db.exec(statement)
  const check = db.prepare(sql('adopt'))
  assert.equal(check.get(baseline)?.action, 'create')
  db.exec('CREATE TABLE unrelated(id INTEGER PRIMARY KEY)')
  assert.equal(check.get(baseline)?.action, 'mismatch')
  db.exec(table)
  assert.equal(check.get(baseline)?.action, 'mismatch')
  db.exec(trigger)
  assert.equal(check.get(baseline)?.action, 'adopt')
  db.exec('DROP TRIGGER notes; CREATE TRIGGER notes AFTER DELETE ON notes BEGIN SELECT 1; END')
  assert.equal(check.get(baseline)?.action, 'mismatch')
})

test('a local file acquires one replica id on the first committed sync migration', t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  for (const statement of scripts('catalog')) db.exec(statement)
  db.exec('CREATE TABLE tasks(title TEXT)')
  const observer = db.prepare(sql('observe'))
  for (const row of observer.all(JSON.stringify({ schema: { tables: [{ name: 'tasks' }] } }))) db.exec(String(row.statement))
  db.exec("INSERT INTO tasks VALUES ('local')")
  assert.equal(db.prepare("SELECT revision FROM mofu_versions WHERE name='tasks'").get()?.revision, 1)
  const identity = () => ({ ...db.prepare('SELECT client,account FROM mofu_client').get() })
  claim(db, '', 'me')
  db.exec('BEGIN')
  claim(db, 'attempt', 'me')
  for (const statement of scripts('schema')) db.exec(statement)
  db.exec('ROLLBACK')
  assert.deepEqual(identity(), { client: '', account: 'me' })
  assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name='mofu_outbox'").get(), undefined)
  claim(db, 'original', 'me')
  claim(db, 'another', 'me')
  claim(db, '', 'me')
  assert.deepEqual(identity(), { client: 'original', account: 'me' })
})
