import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { id, ref, schema, table, text, type SchemaIR } from '@mofu-sync/definition/schema'
import { checkedHistory, difference, planMigration, saveMigration, writeMigration } from '../src/migrations.ts'
import { parseRenames } from '../src/rename.ts'
import { pull } from '../src/pull.ts'
import { preview } from '../src/preview.ts'

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'mofu-rename-'))
  const dir = join(root, 'migrations')
  const file = join(root, 'old.sqlite')
  const config = join(root, 'mofu.config.ts')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const configure = (schema: SchemaIR, queries?: string) => writeFileSync(config, 'export default ' + JSON.stringify({
    schema, queries, generate: { typescript: './db.ts' },
  }))
  function run(...args: string[]) {
    const cli = new URL('../src/bin.ts', import.meta.url).pathname
    return spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8' })
  }
  return { root, dir, file, config, configure, run }
}

test('a dry run writes nothing and previews identical SQL for tables, keys, columns, references and actors', async t => {
  const { root, dir, file, config, configure, run } = fixture(t)
  const db = new DatabaseSync(file)
  db.exec(`
    PRAGMA user_version=17;
    CREATE TABLE items (id TEXT PRIMARY KEY NOT NULL, label TEXT NOT NULL COLLATE NOCASE);
    CREATE INDEX by_label ON items(label COLLATE BINARY);
    CREATE INDEX by_insensitive_label ON items(label COLLATE NOCASE);
    CREATE TABLE pins (item TEXT PRIMARY KEY NOT NULL REFERENCES items(id));
    CREATE VIEW labels AS SELECT id, label FROM items;
    INSERT INTO items VALUES ('a','still private');
    INSERT INTO pins VALUES ('a');
  `)
  db.close()
  const original = readFileSync(file)
  pull(file, config, 'typescript')
  const next = schema({
    notes: table({ uuid: text(), title: text().max(40) }, { key: 'uuid', indexes: { by_label: ['title'] }, sync: 'room' }),
    pins: table({ item: text() }, { key: 'item' }),
  })
  configure(next)
  const options = [
    '--rename', 'items=notes', '--rename', 'items.label=title', '--rename', 'items.id=uuid',
    '--from', file, '--preserve-data',
  ]
  const before = readdirSync(root, { recursive: true })
  const dry = run('migrate', '--dry-run', ...options)
  assert.equal(dry.status, 0, dry.stderr)
  assert.match(dry.stdout, /0001_preview\/actor-room\.sql/)
  assert.match(dry.stdout, /CREATE TABLE "notes"/)
  assert.match(dry.stdout, /"items" → "notes" rows before 1, after 1/)
  assert.doesNotMatch(dry.stdout, /still private/)
  assert.deepEqual(readdirSync(root, { recursive: true }), before)
  const result = run('migrate', '--name', 'adopt', ...options)
  assert.equal(result.status, 0, result.stderr)
  const generated = readFileSync(join(dir, '0001_adopt/device.sql'), 'utf8').trim()
  assert.ok(dry.stdout.includes(generated))
  assert.match(generated, /ALTER TABLE "items" RENAME COLUMN "id" TO "uuid"/)
  assert.match(generated, /ALTER TABLE "items" RENAME TO "notes"/)
  assert.doesNotMatch(generated, /DROP TABLE "items"/)
  const check = run('check', '--from', file, '--preserve-data')
  assert.equal(check.status, 0, check.stderr)
  assert.match(check.stdout, /original rows/)
  assert.equal(run('generate', '--check').status, 0)
  assert.deepEqual(readFileSync(file), original)
  const fresh = new DatabaseSync(':memory:')
  const history = checkedHistory(dir, next)
  for (const step of history.device) {
    for (const sql of step.statements) fresh.exec(sql)
    if (step.baseline) fresh.exec("INSERT INTO items VALUES ('a','Tea'); INSERT INTO pins VALUES ('a')")
  }
  assert.equal(fresh.prepare('SELECT title FROM labels WHERE uuid=?').get('a')!.title, 'Tea')
  assert.equal(fresh.prepare("SELECT [table] FROM pragma_foreign_key_list('pins')").get()!.table, 'notes')
  const custom = fresh.prepare("SELECT name, coll FROM pragma_index_xinfo('by_insensitive_label') WHERE [key]").get()
  assert.deepEqual({ ...custom }, { name: 'title', coll: 'NOCASE' })
  assert.equal(fresh.prepare('SELECT room FROM notes WHERE uuid=?').get('a')!.room, null)
  fresh.close()
})

test('a failed data check or stale named query stops migrate before it leaves SQL or generated files', t => {
  const { root, dir, file, configure, run } = fixture(t)
  const db = new DatabaseSync(file)
  db.exec("CREATE TABLE items (id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL); INSERT INTO items VALUES('1', 'my secret')")
  db.close()
  const before = readFileSync(file)
  const model = (size: number) => schema({ items: table({ id: text(), title: text().max(size) }, { key: 'id' }) })
  pull(file, join(root, 'mofu.config.ts'))
  configure(model(2))
  const args = ['migrate', '--name', 'edit', '--rename', 'items.name=title', '--from', file, '--preserve-data']
  const invalid = run(...args)
  assert.equal(invalid.status, 2)
  assert.match(invalid.stderr, /"items"\."title" violates maxLength in 1 row/)
  assert.doesNotMatch(invalid.stderr, /my secret/)
  assert.deepEqual(readdirSync(dir), ['0000_baseline'])
  configure(model(40), 'queries')
  mkdirSync(join(root, 'queries'))
  writeFileSync(join(root, 'queries/titles.sql'), 'SELECT name FROM items;')
  assert.match(run(...args).stderr, /titles.sql.*name/)
  assert.deepEqual(readdirSync(dir), ['0000_baseline'])
  assert.equal(existsSync(join(root, 'db.ts')), false)
  writeFileSync(join(root, 'queries/titles.sql'), 'SELECT title FROM items;')
  assert.equal(run(...args).status, 0)
  assert.deepEqual(readFileSync(file), before)
})

test('multiple steps preserve values under the current names, report renamed validation fields and detect a changed row', async t => {
  const { dir, file } = fixture(t)
  const old = schema({ items: table({ name: text().min(1), id: text() }, { key: 'id' }) })
  writeMigration(dir, old, 'initial')
  const original = checkedHistory(dir, old)
  const db = new DatabaseSync(file)
  for (const sql of original.device[0]!.statements) db.exec(sql)
  db.exec("INSERT INTO items VALUES ('private','1'); CREATE TABLE mofu_migrations (name TEXT PRIMARY KEY, checksum TEXT NOT NULL)")
  db.prepare('INSERT INTO mofu_migrations VALUES(?,?)').run(original.device[0]!.name, original.device[0]!.checksum)
  db.close()
  const intermediate = schema({ items: table({ title: text().min(1), id: text() }, { key: 'id' }) })
  const next = schema({ notes: table({ heading: text().min(1), id: text() }, { key: 'id' }) })
  const step = (schema: SchemaIR, name: string, ...renames: string[]) =>
    planMigration(dir, schema, name, { renames: parseRenames(renames) })!
  saveMigration(dir, step(intermediate, 'first', 'items.name=title'))
  const plan = step(next, 'second', 'items.title=heading', 'items=notes')
  const first = await preview(file, plan.history, { preserveData: true })
  assert.deepEqual(first.applied, ['0001_first', '0002_second'])
  saveMigration(dir, plan)
  assert.deepEqual(checkedHistory(dir, next), plan.history)
  const check = new DatabaseSync(':memory:')
  for (const migration of plan.history.device) for (const sql of migration.statements) check.exec(sql)
  assert.throws(() => check.exec("INSERT INTO notes VALUES('','x')"), /mofu:minLength:notes.heading/)
  check.close()
  const edit = planMigration(dir, next, 'backfill', { deviceSQL: "UPDATE notes SET heading='changed';" })!
  await assert.rejects(preview(file, edit.history, { preserveData: true }), /change or remove 1 original row/)
})

test('rename handles reference metadata, case-only changes and private columns on a shared table', t => {
  const { dir } = fixture(t)
  const old = schema({
    people: table({ id: id('PersonID') }, { key: 'id' }),
    work: table({ id: text(), by: ref('people') }, { key: 'id' }),
    rooms: table({ id: text(), label: text(), memo: text().nullable().local() }, { key: 'id', sync: 'group' }),
  })
  writeMigration(dir, old, 'initial')
  const next = schema({
    People: table({ id: id('PersonID') }, { key: 'id' }),
    work: table({ id: text(), by: ref('People') }, { key: 'id' }),
    rooms: table({ id: text(), label: text(), draft: text().nullable().local() }, { key: 'id', sync: 'group' }),
  })
  const plan = planMigration(dir, next, 'update', { renames: parseRenames(['people=People', 'rooms.memo=draft']) })!
  assert.match(plan.files.get('device.sql')!, /RENAME COLUMN "memo" TO "draft"/)
  assert.equal(plan.files.get('actor-group.sql')!.trim(), '')
  const bad = (spec: string, error: RegExp) => assert.throws(() => difference(old, next, parseRenames([spec])), error)
  bad('work.by=id', /unused/)
  bad('rooms.label=draft', /synced/)
  bad('missing=People', /source/)
  bad('rooms.unknown=name', /source/)
  bad('rooms.memo=missing', /destination/)
  bad('rooms.memo=rooms.draft', /--rename/)
  assert.throws(() => difference(old, next, parseRenames(['rooms.memo=draft', 'rooms.memo=draft'])), /distinct/)
  assert.throws(() => difference(old, next), /--rename/)
})
