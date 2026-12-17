import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { until } from '../../durable-objects/test/host.ts'
import { manifest } from '../../durable-objects/test/manifest.ts'
import { App, host, stopAll, tasks } from './app.ts'
import { schema } from './tables.ts'

// The app's own migrations, of tables Mofu's triggers are on.

after(stopAll)

// As Drizzle Kit changes what SQLite has no statement for: another table is made, filled, and given the name.
const rebuild = `
  create table __new_tasks (id text primary key not null, title text not null, state text not null default 'new', votes integer not null default 0, workspace text, draft integer);
  insert into __new_tasks select * from tasks;
  drop table tasks;
  alter table __new_tasks rename to tasks`
const id = text().primaryKey()
const next = { ...schema, tasks: sqliteTable('tasks', { id, title: text().notNull(), state: text().notNull().default('new'), votes: integer().notNull().default(0), workspace: text() }) as unknown as typeof tasks }
const outbox = (a: App) => a.db.prepare(`select op ->> '$.kind' as kind, "key" from mofu_outbox order by seq`).all().map((r) => `${r.kind} ${r.key}`)

test('a table is made anew beneath Mofu: what was written before is sent once, the migration itself is not, and what comes after is', async () => {
  const h = await host()
  const a = await new App(h, 'alice').open()
  await a.one.connect()
  a.make('sent')
  await a.one.waitForPendingWrites()
  await a.one.disconnect()
  a.make('waits')
  a.write(`update tasks set title = 'edited' where id = 'sent'`)
  let runs = 0
  const migrate = async () => void (runs++ || a.db.exec(rebuild))
  await a.open(manifest, false, { schema: next, migrate })
  assert.deepEqual([outbox(a), a.rows.map((r) => r.title)], [["insert 'waits'", "update 'sent'"], ['edited', 'waits']])
  a.write(`insert into tasks (id, title, workspace) values ('later', 'later', 'one')`)
  assert.deepEqual(outbox(a).at(-1), "insert 'later'")
  await a.one.connect()
  await a.one.waitForPendingWrites()
  const { rows } = await h.tell('state')
  assert.deepEqual(rows.map((r: { id: string; title: string; state: string }) => [r.id, r.title, r.state]).sort(), [['later', 'later', 'new'], ['sent', 'edited', 'open'], ['waits', 'waits', 'open']])
  // With nothing new to migrate the triggers stay where they are, whoever else writes meanwhile.
  await a.open(manifest, false, { schema: next, migrate: async () => a.db.exec(`update tasks set title = 'by another tab' where id = 'sent'`) })
  assert.deepEqual([runs, outbox(a)], [1, ["update 'sent'"]])
  await until('all is well', () => a.failed.length === 0)
})

test('a migration that fails leaves what was written, and the app is opened again with it', async () => {
  const h = await host()
  const a = await new App(h, 'alice').open()
  a.make('t')
  await assert.rejects(a.open(manifest, false, { schema: next, migrate: async () => { throw new Error('the disk is full') } }), /the disk is full/)
  await a.open()
  a.write(`update tasks set votes = 1`)
  assert.deepEqual(outbox(a), ["insert 't'", "update 't'"])
})
