import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'

const script = join(import.meta.dirname, '../starter/create.ts')
function project(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), 'mofu-fresh-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const dir = join(cwd, 'an app')
  // A nested node --test skips all files if it inherits the outer runner.
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  const run = (...args: string[]) => execFileSync('pnpm', args, { cwd: dir, encoding: 'utf8', env })
  const create = (...args: string[]) =>
    execFileSync(process.execPath, [script, dir, ...args], { cwd, encoding: 'utf8' })
  return { cwd, dir, create, run }
}

test('a separate project starts with one linked runtime and can add sync later', t => {
  const { dir, run, create } = project(t)
  create('--native')
  assert.deepEqual(readdirSync(join(dir, 'generated')).sort(), ['Mofu.gen.swift', 'Mofu.kt', 'mofu.rs', 'mofu.ts'])
  assert.match(run('start'), /Buy tea/)
  assert.match(run('start'), /Buy tea/)
  const inspect = () => JSON.parse(run('exec', 'mofu', 'inspect', '--from', 'tasks.sqlite', '--json'))
  assert.equal(inspect().tables[0].rows, 1)
  assert.equal(inspect().delivery, null)
  const file = join(dir, 'mofu.schema.ts')
  const local = readFileSync(file, 'utf8')
  const shared = local.replace("key: 'id'", "key: 'id', sync: 'list'")
  assert.notEqual(shared, local)
  writeFileSync(file, shared)
  const config = join(dir, 'mofu.config.ts')
  writeFileSync(config, readFileSync(config, 'utf8').replace('generate: {', "generate: {\n    server: './generated/server.ts',"))
  run('exec', 'mofu', 'migrate', '--name', 'share', '--from', 'tasks.sqlite', '--preserve-data')
  copyFileSync(join(import.meta.dirname, '../starter/sync.test.ts'), join(dir, 'sync.test.ts'))
  run('check')
  assert.match(run('exec', 'node', '--test', 'sync.test.ts'), /share a task and keep a private one/)
  assert.match(run('start'), /Buy tea/)
  const report = inspect()
  assert.deepEqual(report.migrations, ['0000_initial', '0001_share'])
  assert.equal(report.tables[0].rows, 1)
  assert.equal(report.delivery.pendingWrites, 0)
})

test('a starter can adopt a schema and check real data without retaining a file or row', t => {
  const { cwd, dir, run, create } = project(t)
  const path = join(cwd, 'source.sqlite')
  const db = new DatabaseSync(path)
  db.exec("CREATE TABLE saved (id INTEGER PRIMARY KEY, title TEXT); INSERT INTO saved VALUES(8, 'private-row')")
  db.close()
  const before = readFileSync(path)
  const output = create('--from', path)
  assert.doesNotMatch(output, /private-row/)
  assert.match(output, /All original rows/)
  assert.match(run('start'), /saved/)
  const sample = run('preview', '--from', path)
  assert.match(sample, /Sample rows 1/)
  assert.doesNotMatch(sample, /private-row/)
  assert.deepEqual(readdirSync(join(dir, 'migrations')), ['0000_baseline'])
  assert.deepEqual(readFileSync(path), before)
  assert.ok(!readdirSync(dir).some(f => f.endsWith('.sqlite')))
})

test('preview includes committed WAL pages and keeps uncommitted writes private', t => {
  const { cwd, dir, create, run } = project(t)
  const path = join(cwd, 'reading list.sqlite')
  using source = new DatabaseSync(path)
  source.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA wal_autocheckpoint=0;
    CREATE TABLE folders(id INTEGER PRIMARY KEY, label TEXT NOT NULL);
    CREATE TABLE books(id INTEGER PRIMARY KEY, folder INTEGER REFERENCES folders);
    PRAGMA wal_checkpoint(TRUNCATE);
    INSERT INTO folders VALUES (0,'Private folder');
    INSERT INTO books VALUES (1,0), (2,NULL);
  `)
  create('--from', path)
  assert.match(readFileSync(join(dir, 'main.ts'), 'utf8'), /include\(model.relations.books.folder\)/)
  const before = readFileSync(path)
  const wal = readFileSync(path + '-wal')
  source.exec('BEGIN IMMEDIATE; INSERT INTO books VALUES(3,0)')
  const output = run('preview', '--from', path)
  assert.doesNotMatch(output, /Private folder/)
  assert.match(output, /Sample rows 2/)
  assert.match(output, /Related rows 1/)
  assert.deepEqual(readFileSync(path), before)
  assert.deepEqual(readFileSync(path + '-wal'), wal)
  assert.equal(source.prepare('SELECT count(*) AS n FROM books').get()?.n, 3)
  source.exec('ROLLBACK')
  assert.equal(source.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name LIKE 'mofu_%'").get()?.n, 0)
})

test('invalid options or a failed import cannot overwrite the destination or leave a partial app', t => {
  const { cwd, dir } = project(t)
  for (const flags of [['--ui', 'next'], ['--ui', 'vue', '--from', 'missing'], ['--from', 'missing']]) {
    assert.equal(spawnSync(process.execPath, [script, dir, ...flags], { cwd }).status, 1)
    assert.deepEqual(readdirSync(cwd), [])
  }
  writeFileSync(dir, 'keep')
  assert.equal(spawnSync(process.execPath, [script, dir], { cwd }).status, 1)
  assert.equal(readFileSync(dir, 'utf8'), 'keep')
  assert.ok(!existsSync(join(cwd, 'package.json')))
})
