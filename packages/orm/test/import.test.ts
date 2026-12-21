import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'
import { sqlite } from '../src/node.ts'

test('pull, baseline adoption, a fresh database and an additive migration retain the original rows, constraints and version', async (t) => {
  const root = mkdtempSync(new URL('../../../examples/notes/import-', import.meta.url).pathname)
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cli = new URL('../../cli/src/bin.ts', import.meta.url).pathname
  const run = (...args: string[]) => execFileSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8', stdio: 'pipe' })
  const dbFile = resolve(root, 'existing.db')
  const original = new DatabaseSync(dbFile)
  original.exec(`
    PRAGMA user_version=82;
    CREATE TABLE entries (id TEXT PRIMARY KEY NOT NULL, label TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0, score NUMERIC, UNIQUE(label));
    CREATE INDEX labels ON entries(label);
    INSERT INTO entries (id,label) VALUES ('a','private data');
    CREATE TABLE logs (message TEXT);
    CREATE TABLE history (id INTEGER PRIMARY KEY AUTOINCREMENT, label TEXT NOT NULL);
    INSERT INTO history VALUES (50,'deleted');
    DELETE FROM history;
    CREATE TRIGGER entries AFTER INSERT ON entries BEGIN INSERT INTO logs VALUES(NEW.label); END;`)
  original.close()
  const before = readFileSync(dbFile)
  const log = run('pull', '--from', 'existing.db')
  assert.match(log, /NUMERIC/)
  assert.match(log, /no primary key/)
  assert.deepEqual(before, readFileSync(dbFile))
  const file = resolve(root, 'mofu.schema.ts')
  const get = () => readFileSync(file, 'utf8')
  assert.doesNotMatch(get(), /private data/)
  assert.match(get(), /"id": rowId\(\)/)
  run('generate')
  run('generate', '--check')
  const verification = run('check', '--from', 'existing.db')
  assert.match(verification, /"entries" rows before 1, after 1/)
  assert.match(verification, /Integrity and foreign keys passed/)
  assert.doesNotMatch(verification, /private data/)
  assert.match(run('check', '--from', 'existing.db', '--preserve-data'), /original rows/)
  assert.throws(() => run('check', '--preserve-data'))
  assert.deepEqual(before, readFileSync(dbFile))
  assert.throws(() => run('pull', '--from', 'existing.db'), /exists/)
  const generated = pathToFileURL(resolve(root, 'generated/mofu.ts')).href
  const local = await import(generated)
  const source = sqlite(dbFile)
  const old = await local.open({ database: source })
  assert.equal((await old.from(local.entries).first()).label, 'private data')
  assert.deepEqual((await old.sql("SELECT name FROM sqlite_schema WHERE type='table' AND name GLOB 'mofu_*' ORDER BY name"))
    .map((r: { name: string }) => r.name), ['mofu_migrations', 'mofu_versions'])
  assert.equal((await old.delivery().get()).needsSync, false)
  const saved = await old.insert(local.history, { label: 'new' })
  assert.equal(saved.id, 51)
  assert.equal((await old.find(local.history, saved.id)).label, 'new')
  await assert.rejects(local.open({ database: source, pollInterval: -1 }), /pollInterval/)
  const settings = await local.open({ file: resolve(root, 'account.db'), identity: 'one' })
  await settings.close()
  await assert.rejects(local.open(resolve(root, 'account.db')), /another identity/)
  await assert.rejects(local.open({ file: resolve(root, 'account.db'), identity: 'two' }), /another identity/)
  const native = new DatabaseSync(resolve(root, 'native.db'))
  native.exec('CREATE TABLE mofu_catalog (abi INTEGER)')
  native.close()
  await assert.rejects(local.open(resolve(root, 'native.db')), /native Mofu storage/)
  old.close()
  writeFileSync(
    file,
    get()
      .replace('key: "id",', 'key: "id", sync: "space",')
      .replace('"score": real(', '"memo": text({ nullable: true }),\n    "score": real('),
  )
  assert.throws(() => run('generate', '--check'), /mofu migrate/)
  run('migrate', '--name', 'allow_sync')
  run('check')
  const next = await import(generated + '?new')
  const upgraded = await next.open({ database: source })
  assert.equal((await upgraded.sql('PRAGMA user_version'))[0].user_version, 82)
  assert.deepEqual(await upgraded.from(next.entries).first(), {
    id: 'a',
    label: 'private data',
    count: 0,
    memo: null,
    score: null,
    space: null,
  })
  await upgraded.insert(next.entries, { id: 'b', label: 'new' })
  await assert.rejects(upgraded.insert(next.entries, { id: 'c', label: 'new' }), /UNIQUE/)
  assert.equal((await upgraded.from(next.logs).first()).message, 'new')
  upgraded.close()
  await assert.rejects(local.open({ database: source }), /newer/)
  await source.close()
  const fresh = sqlite()
  const other = await next.open({ database: fresh })
  assert.deepEqual(await other.from(next.entries).all(), [])
  other.close()
  await fresh.close()
  const unrelated = new DatabaseSync(':memory:')
  unrelated.exec("CREATE TABLE memo(body TEXT); INSERT INTO memo VALUES ('preserve')")
  const wrong = sqlite(unrelated)
  await assert.rejects(next.open({ database: wrong }), /baseline at "entries"/)
  assert.equal(unrelated.prepare('SELECT body FROM memo').get()?.body, 'preserve')
  assert.deepEqual(
    unrelated
      .prepare('SELECT name FROM sqlite_schema')
      .all()
      .map((r) => r.name),
    ['memo'],
  )
  await wrong.close()
  unrelated.close()
  assert.doesNotMatch(readFileSync(resolve(root, 'migrations/0000_baseline/device.sql'), 'utf8'), /private data/)
})

test('init --local generates only the requested SDKs and adding an actor does not publish old rows', async t => {
  const root = mkdtempSync(new URL('../../../examples/notes/single-', import.meta.url).pathname)
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cli = new URL('../../cli/src/bin.ts', import.meta.url).pathname
  const run = (...args: string[]) => execFileSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8', stdio: 'pipe' })
  run('init', '--local', '--targets', 'typescript,swift,kotlin,rust')
  const file = resolve(root, 'mofu.schema.ts')
  const config = resolve(root, 'mofu.config.ts')
  const local = readFileSync(file, 'utf8')
  assert.doesNotMatch(local, /sync:/)
  assert.doesNotMatch(readFileSync(config, 'utf8'), /server:/)
  run('migrate', '--name', 'initial')
  for (const path of ['Mofu.gen.swift', 'Mofu.kt', 'mofu.rs']) {
    assert.match(readFileSync(resolve(root, 'generated', path), 'utf8'), /maxLength/)
  }
  const module = pathToFileURL(resolve(root, 'generated/mofu.ts')).href
  const api = await import(module)
  const path = resolve(root, 'app.db')
  const offline = await api.open(path)
  assert.equal(offline.sync, undefined)
  const row = await offline.insert(api.todos, { id: 'a', title: 'Private', createdAt: 1 })
  assert.equal(row.done, false)
  await offline.close()
  writeFileSync(file, local.replace("key: 'id',", "key: 'id', sync: 'list',"))
  writeFileSync(config, readFileSync(config, 'utf8').replace('generate: {', "generate: { server: './generated/server.ts',"))
  run('migrate', '--name', 'share')
  assert.match(run('check', '--from', path, '--preserve-data'), /original rows/)
  const shared = await import(module + '?shared')
  const db = await shared.open(path)
  assert.equal((await db.find(shared.todos, 'a')).list, null)
  const list = db.list('home')
  assert.equal(await list.find(shared.todos, 'a'), undefined)
  await db.byKey(shared.todos, 'a').update({ list: 'home' })
  assert.equal((await list.find(shared.todos, 'a')).title, 'Private')
  assert.equal((await list.delivery().get()).writes, 1)
  await db.close()
})

test('an installed local project can rename a table and a constrained column, preview before writing and reopen the file', async t => {
  const root = mkdtempSync(new URL('../../../examples/notes/rename-', import.meta.url).pathname)
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cli = new URL('../../cli/src/bin.ts', import.meta.url).pathname
  const run = (...args: string[]) => execFileSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8', stdio: 'pipe' })
  run('init', '--local')
  run('migrate', '--name', 'initial')
  const generated = resolve(root, 'generated/mofu.ts')
  const current = pathToFileURL(generated).href
  const first = await import(current)
  const file = resolve(root, 'app.sqlite')
  await using original = await first.open(file)
  await original.insert(first.todos, { id: '123', title: 'Tea 🍵', createdAt: 5 })
  await original.sql('CREATE VIEW user_titles AS SELECT title AS old_title FROM todos')
  await original.close()
  const schema = resolve(root, 'mofu.schema.ts')
  const updated = readFileSync(schema, 'utf8').replace('todos: table', 'tasks: table').replace('title: text', 'summary: text')
  writeFileSync(schema, updated)
  const inputs = ['--from', file, '--preserve-data', '--rename', 'todos.title=summary', '--rename', 'todos=tasks']
  const snapshot = [file, generated].map(p => readFileSync(p))
  assert.match(run('migrate', '--dry-run', ...inputs), /ALTER TABLE "todos" RENAME COLUMN "title" TO "summary"/)
  assert.deepEqual([file, generated].map(p => readFileSync(p)), snapshot)
  run('migrate', '--name', 'new_names', ...inputs)
  assert.match(run('check', '--from', file, '--preserve-data'), /"todos" → "tasks" rows before 1, after 1/)
  const second = await import(current + '?afterRename')
  await using upgraded = await second.open(file)
  assert.deepEqual(await upgraded.find(second.tasks, '123'), { id: '123', summary: 'Tea 🍵', done: false, createdAt: 5 })
  assert.equal((await upgraded.sql('SELECT * FROM user_titles'))[0].old_title, 'Tea 🍵')
  await assert.rejects(upgraded.sql("UPDATE tasks SET summary=''"), /mofu:minLength:tasks.summary/)
  await upgraded.byKey(second.tasks, '123').update({ summary: 'Coffee' })
  assert.equal((await upgraded.sql('SELECT * FROM user_titles'))[0].old_title, 'Coffee')
  await upgraded.close()
  assert.match(run('check', '--from', file, '--preserve-data'), /0 pending migrations/)
})

test('pulled references preserve zero keys and observe parent writes and legacy delete actions', { timeout: 15_000 }, async t => {
  const cwd = mkdtempSync(new URL('../../../examples/notes/links-', import.meta.url).pathname)
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const cli = new URL('../../cli/src/bin.ts', import.meta.url).pathname
  const run = (...args: string[]) => execFileSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' })
  const path = resolve(cwd, 'library.sqlite')
  {
    using original = new DatabaseSync(path)
    original.exec(`
      CREATE TABLE lists (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE books (id INTEGER PRIMARY KEY, list INTEGER REFERENCES lists ON DELETE SET NULL);
      INSERT INTO lists VALUES (0,'Library');
      INSERT INTO books VALUES (42,0);
    `)
  }
  run('pull', '--from', path, '--targets', 'typescript')
  run('generate')
  const { open, books, lists, relations } = await import(pathToFileURL(resolve(cwd, 'generated/mofu.ts')).href)
  await using db = await open(path)
  const link = relations.books.list
  const updates = db.from(books).include(link).watchFirst().values({ signal: AbortSignal.timeout(10_000) })
  try {
    const first = (await updates.next()).value
    assert.deepEqual(first.related, { state: 'loaded', value: { id: 0, name: 'Library' } })
    assert.deepEqual((await db.from(lists).includeMany(link).first()).children, [{ id: 42, list: 0 }])
    await db.byKey(lists, 0).update({ name: 'Reading' })
    assert.equal((await updates.next()).value.related.value.name, 'Reading')
    await db.byKey(lists, 0).delete()
    assert.deepEqual((await updates.next()).value, { row: { id: 42, list: null }, related: { state: 'none' } })
    await assert.rejects(db.insert(books, { list: 0 }), /FOREIGN KEY/)
    assert.deepEqual(await db.sql('PRAGMA foreign_key_check'), [])
  } finally {
    await updates.return()
  }
})
