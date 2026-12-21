import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { dateOnly, integer, real, schema, table, text } from '@mofu-sync/definition/schema'
import { compileQuery } from '../src/sql.ts'
import { writeMigration } from '../src/migrations.ts'

const model = schema({
  tasks: table({ id: text(), day: dateOnly(), estimate: real().nullable() }, { key: 'id', sync: 'group' }),
  comments: table({ id: text(), task: text() }, { key: 'id', sync: 'group' }),
  accounts: table({ id: text() }, { key: 'id', sync: 'user' }),
  recent: table({ id: integer(), title: text() }, { key: 'id' }),
})

function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:', { enableDoubleQuotedStringLiterals: false })
  t.after(() => db.close())
  db.exec(`
    CREATE TABLE tasks(id TEXT, day TEXT, estimate REAL, "group" TEXT COLLATE NOCASE);
    CREATE TABLE comments(id TEXT, task TEXT, "group" TEXT);
    CREATE TABLE accounts(id TEXT, user TEXT);
    CREATE TABLE recent(id INTEGER PRIMARY KEY, title TEXT NOT NULL);
    CREATE TABLE unmanaged(id INTEGER);
    CREATE VIEW everything AS SELECT id FROM tasks;
    INSERT INTO tasks VALUES ('a','2025-01-31',2.5,'home'), ('b','2025-01-31',3,'HOME');
    INSERT INTO comments VALUES ('one','a','home'), ('two','a','HOME');
  `)
  return { db, compile: (sql: string) => compileQuery(db, model, 'summary', sql) }
}

test('scoped SQL filters both sides of joins, nested SELECT and compound queries with BINARY actor ids', t => {
  const { db, compile } = fixture(t)
  const source = `-- @actor group
    WITH selected AS (SELECT id FROM tasks WHERE day >= :start OR 1)
    SELECT s.id, count(c.id) AS total FROM selected s JOIN comments c ON c.task = s.id
    WHERE s.id IN (SELECT id FROM tasks) GROUP BY s.id LIMIT :limit;`
  const plan = compile(source)
  assert.deepEqual(plan.reads, ['comments', 'tasks'])
  assert.deepEqual(plan.bindings, ['__mofu_actor', '__mofu_actor', 'start', 'limit'])
  assert.equal(plan.parameters[0]!.type.logical?.type, 'date')
  assert.equal(plan.parameters[1]!.type.kind, 'integer')
  assert.deepEqual(db.prepare(plan.sql).all('home', 'home', '2026-02-27', 20).map(r => ({ ...r })), [{ id: 'a', total: 1 }])
  const union = compile('-- @actor group\nSELECT id FROM tasks UNION SELECT id FROM comments')
  assert.deepEqual(db.prepare(union.sql).all('home', 'home').map(r => r.id), ['a', 'one'])
  const counts = compile('-- @actor group\nSELECT count(*) AS total FROM tasks')
  assert.equal(db.prepare(counts.sql).get('home')!.total, 1)
  const database = compile('-- @database\nSELECT id FROM everything ORDER BY id')
  assert.deepEqual(db.prepare(database.sql).all().map(r => r.id), ['a', 'b'])
  assert.deepEqual(database.reads, ['tasks'])
})

test('implicit, mixed, shadowed and qualified actor reads fail at generation time. Scoped mutations require an explicit filter', t => {
  const { compile } = fixture(t)
  assert.throws(() => compile('SELECT id FROM tasks'), /Choose a scope/)
  for (const [query, reason] of [
    ['SELECT id FROM main.tasks', /unqualified/],
    ['SELECT id FROM [main].[tasks]', /unqualified/],
    ["SELECT id FROM 'main'.tasks", /unqualified/],
    ['SELECT id FROM everything', /through a view/],
    ['SELECT id FROM tasks UNION SELECT id FROM accounts', /stay inside/],
    ['SELECT id FROM recent', /shared table/],
    ['WITH tasks AS (SELECT * FROM main.tasks) SELECT id FROM tasks', /unqualified/],
    ['UPDATE tasks SET day=:day RETURNING day', /WHERE/],
    ['DELETE FROM tasks', /WHERE/],
  ] as const) assert.throws(() => compile('-- @actor group\n' + query), reason, query)
  assert.throws(() => compile('WITH gone AS (SELECT id FROM tasks) DELETE FROM tasks WHERE id IN gone'), /@database/)
  assert.throws(() => compile('-- @actor group\n-- @database\nSELECT id FROM tasks'), /repeated/)
  assert.throws(() => compile('-- @actor other\nSELECT id FROM tasks'), /Unknown actor/)
  const all = compile('-- @database\nUPDATE tasks SET day=:day RETURNING day')
  assert.equal(all.write, true)
  assert.equal(all.result[0]!.type.logical?.type, 'date')
})

test('bindings repeat in SQLite order without interpreting comments, strings or escaped quotes. INSERT uses target position', t => {
  const { db, compile } = fixture(t)
  const plan = compile(`INSERT INTO recent (id, title) VALUES (:first, :label), (:other, :label)
    /* ignore :notBound; ? */ ON CONFLICT (id) DO UPDATE SET title='it''s $1 :ignored ;' -- :alsoIgnored
    RETURNING id, title; -- :after`)
  assert.deepEqual(plan.parameters.map(p => [p.name, p.type.kind]), [['first', 'integer'], ['label', 'text'], ['other', 'integer']])
  assert.deepEqual(plan.bindings, ['first', 'label', 'other', 'label'])
  assert.equal(db.prepare('SELECT count(*) AS n FROM recent').get()!.n, 0)
  assert.equal(db.prepare(plan.sql).all(1, '☕', 2, '☕').length, 2)
  assert.equal(db.prepare(plan.sql).all(1, 'tea', 2, 'tea')[0]!.title, "it's $1 :ignored ;")
  assert.throws(() => compile('SELECT id FROM recent WHERE id=:x OR title=:x'), /Conflicting types/)
  assert.throws(() => compile('-- @param x text\nINSERT INTO recent (id,title) VALUES(:x,:label)'), /Conflicting types/)
})

test('inference is conservative for outer joins and nullable aggregates, accepts explicit expression types and dependencies', t => {
  const { compile } = fixture(t)
  const plan = compile(`-- @actor group
-- @param exact real?
-- @reads recent
-- @result start tasks.day!
-- @result label text?
SELECT t.day AS start, c.id, count(*) AS total, sum(t.estimate) AS cost,
  avg(t.estimate) AS mean, min(t.day) AS firstDay, nullif(t.id, 'x') AS label
FROM tasks t LEFT JOIN comments c ON c.task=t.id WHERE t.estimate IS NOT :exact GROUP BY t.day`)
  assert.deepEqual(plan.reads, ['comments', 'recent', 'tasks'])
  assert.equal(plan.result[4]!.type.kind, 'real')
  assert.equal(plan.result[5]!.type.logical?.type, 'date')
  assert.deepEqual(plan.result.map(r => r.type.nullable), [false, true, false, true, true, true, true])
  assert.equal(plan.parameters[0]!.type.nullable, true)
})

test('reject invalid SQL and ambiguous or unused annotations with guidance', t => {
  const { compile } = fixture(t)
  for (const [query, error] of [
    ['SELECT missing FROM recent', /no such column/],
    ['SELECT id FROM unmanaged', /Unknown dependency/],
    ['DELETE FROM unmanaged', /declared table/],
    ['SELECT id FROM recent WHERE id=?1', /named parameter/],
    ['SELECT id FROM recent WHERE id=$arg', /named parameter/],
    ['SELECT id FROM recent WHERE id=:__mofu_actor', /Reserved/],
    ["SELECT 'x' AS label, count(*) AS total FROM recent", /@result label/],
    ['SELECT count(*) + 1 AS total FROM recent', /@result total/],
    ['SELECT count(*) FROM recent', /alias/],
    ['SELECT id, title AS id FROM recent', /collide/],
    ['SELECT id FROM recent; DELETE FROM recent', /one SQLite/],
    ['SELECT id FROM recent WHERE id > :first + :second', /@param second/],
    ['-- @param first money\nSELECT id FROM recent', /Unknown SQL type/],
    ['-- @param unused text\nSELECT id FROM recent', /Unused @param/],
    ['-- @result missing text\nSELECT id FROM recent', /Unused @result/],
    ['-- @result id text\nSELECT id FROM recent', /Wrong declared type/],
    ['-- @reads missing\nSELECT id FROM recent', /Unknown dependency/],
    ['-- @result n text\n-- @result n text\nSELECT 1 AS n', /Duplicate/],
    ['SELECT 1 AS n -- @result n integer', /before the statement/],
    ['PRAGMA journal_mode=OFF', /Expected SELECT/],
  ] as const) assert.throws(() => compile(query), error, query)
})

function project(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'mofu-query-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const folder = join(dir, 'queries')
  mkdirSync(folder)
  writeMigration(join(dir, 'migrations'), model, 'first')
  writeFileSync(join(dir, 'mofu.config.ts'), 'export default ' + JSON.stringify({
    schema: model, generate: { typescript: 'app.ts', swift: 'App.swift', kotlin: { file: 'App.kt', package: 'example' }, rust: 'app.rs' },
    queries: 'queries',
  }))
  const cli = new URL('../src/bin.ts', import.meta.url).pathname
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd: dir, encoding: 'utf8' })
  return { dir, file: join(folder, 'titles.sql'), cli, run, out: join(dir, 'app.ts') }
}

test('check, generate and stale-file detection use the same plans and leave the previous outputs intact on error', t => {
  const { dir, run, file, out } = project(t)
  writeFileSync(file, 'SELECT title FROM recent;')
  assert.equal(run('generate').status, 0)
  const original = readFileSync(out, 'utf8')
  assert.equal(run('generate', '--check').status, 0)
  assert.equal(run('check').status, 0)
  writeFileSync(file, 'SELECT typo FROM recent;')
  assert.match(run('check').stderr, /titles.sql.*typo/)
  assert.equal(run('generate').status, 2)
  assert.equal(readFileSync(out, 'utf8'), original)
  rmSync(file)
  assert.equal(run('generate', '--check').status, 1)
  assert.equal(run('generate').status, 0)
  assert.equal(existsSync(join(dir, 'sync/queries.ir.json')), false)
  assert.doesNotMatch(readFileSync(out, 'utf8'), /export const queries/)
  assert.equal(run('generate', '--check').status, 0)
})

test('generate --watch handles adding, fixing and deleting a .sql file without restarting the CLI', { timeout: 20_000 }, async t => {
  const { dir, cli, file, out } = project(t)
  const child = spawn(process.execPath, [cli, 'generate', '--watch'], { cwd: dir })
  const closed = once(child, 'exit')
  let log = ''
  child.stdout.on('data', chunk => { log += chunk })
  child.stderr.on('data', chunk => { log += chunk })
  const wait = async (predicate: () => boolean) => {
    const until = Date.now() + 5_000
    while (!predicate()) {
      if (child.exitCode !== null || Date.now() > until) assert.fail('CLI watcher did not update\n' + log)
      await delay(25)
    }
  }
  try {
    await wait(() => existsSync(out))
    writeFileSync(file, 'SELECT typo FROM recent')
    await wait(() => log.includes('typo'))
    writeFileSync(file, 'SELECT title FROM recent')
    await wait(() => readFileSync(out, 'utf8').includes('SELECT title FROM recent'))
    rmSync(file)
    await wait(() => existsSync(out) && !readFileSync(out, 'utf8').includes('export const queries'))
  } finally {
    child.kill('SIGTERM')
    await closed
  }
})

test('a single IN argument binds a typed list, while separate bounds, tuples and explicit scalars stay scalar', t => {
  const { db, compile } = fixture(t)
  const plan = compile(`-- @actor group
    SELECT t.id, day FROM tasks t
    WHERE t.id IN (:ids) AND t.day BETWEEN :start AND :end
      AND estimate NOT IN (:exclude) AND t.id IN (:ids)
    ORDER BY day LIMIT :offset,:size`)
  assert.deepEqual(plan.parameters.map(p => [p.name, p.type.logical?.type ?? p.type.kind, !!p.list, p.type.nullable]), [
    ['ids', 'text', true, false], ['start', 'date', false, false], ['end', 'date', false, false],
    ['exclude', 'real', true, false], ['offset', 'integer', false, false], ['size', 'integer', false, false],
  ])
  assert.deepEqual(plan.bindings, ['__mofu_actor', 'ids', 'start', 'end', 'exclude', 'ids', 'offset', 'size'])
  assert.deepEqual(plan.reads, ['tasks'])
  const run = (include: string[], exclude: number[] = []) =>
    db.prepare(plan.sql).all('home', JSON.stringify(include), '2025-01-01', '2025-01-31',
      JSON.stringify(exclude), JSON.stringify(include), 0, 3).map(r => r.id)
  assert.deepEqual(run(['a', 'a', 'b']), ['a'])
  assert.deepEqual(run(['a'], [2.5]), [])
  assert.deepEqual(run([]), [])
  const fixed = compile('SELECT id FROM recent WHERE id IN (:left, :right)')
  assert.deepEqual(fixed.parameters.map(p => [p.type.kind, p.list]), [['integer', undefined], ['integer', undefined]])
  const one = compile('-- @param x integer\nSELECT title FROM recent WHERE id IN (:x) OR id = :x')
  assert.doesNotMatch(one.sql, /json_each/)
  const expression = compile('-- @param names text[]\nSELECT id FROM recent WHERE lower(title) IN (:names)')
  assert.equal(expression.parameters[0]!.list, true)
  assert.throws(() => compile('SELECT title FROM recent WHERE id IN (:x) OR id = :x'), /sole parameter/)
  assert.throws(() => compile('-- @param ids integer[]\nSELECT title FROM recent WHERE id = :ids'), /sole parameter/)
  assert.throws(() => compile('-- @param ids integer?[]\nSELECT id FROM recent WHERE id IN (:ids)'), /cannot contain NULL/)
  assert.throws(() => compile('-- @param ids bytes[]\nSELECT 1 AS one WHERE randomblob(1) IN (:ids)'), /list of BLOBs/)
  assert.throws(() => compile('SELECT id FROM recent WHERE id IN (:ids) OR title IN (:ids)'), /Conflicting types/)
})

test('actor SQL updates and deletes bind the owner after SET and contain every OR branch', t => {
  const { db, compile } = fixture(t)
  db.exec("INSERT INTO tasks VALUES ('c', '2026-02-02', 9, NULL)")
  const update = compile(`-- @actor group
    UPDATE "tasks" SET day = :day, estimate = :estimate
    WHERE id IN (:ids) OR 1 -- RETURNING id
    RETURNING id, day, "group";`)
  assert.equal(update.write, true)
  assert.equal(update.actor, 'group')
  assert.deepEqual(update.bindings, ['day', 'estimate', '__mofu_actor', 'ids'])
  assert.equal(update.parameters[0]?.type.logical?.type, 'date')
  assert.deepEqual(db.prepare(update.sql).all('2026-01-01', 1, 'home', '["b"]').map(row => row.id), ['a'])
  assert.deepEqual(db.prepare('SELECT estimate FROM tasks ORDER BY id').all().map(row => row.estimate), [1, 3, 9])

  const remove = compile('-- @actor group\nDELETE FROM tasks WHERE id = :id OR day IS NOT NULL RETURNING id')
  assert.deepEqual(remove.bindings, ['__mofu_actor', 'id'])
  assert.deepEqual(db.prepare(remove.sql).all('HOME', 'c').map(row => row.id), ['b'])
  const noResult = compile('-- @actor group\nDELETE FROM tasks WHERE 1')
  assert.equal(db.prepare(noResult.sql).run('home').changes, 1)
  assert.deepEqual(db.prepare('SELECT id FROM tasks').all().map(row => row.id), ['c'])
})

test('scoped mutations refuse actor moves, key edits, additional tables and replacement conflicts', t => {
  const { db, compile } = fixture(t)
  for (const sql of [
    'UPDATE tasks SET "group" = NULL WHERE 1',
    "UPDATE tasks SET id='a' WHERE 1",
    'UPDATE tasks SET rowid=17 WHERE 1',
    'UPDATE OR REPLACE tasks SET day=:day WHERE 1',
    "UPDATE tasks SET day='2026-12-03' FROM comments WHERE comments.task = tasks.id",
    'UPDATE tasks SET estimate=1 WHERE id IN (SELECT id FROM tasks)',
    'DELETE FROM tasks WHERE id IN (SELECT id FROM comments)',
    'DELETE FROM tasks WHERE (id,day,estimate,"group") IN tasks',
    "DELETE FROM tasks WHERE 1 RETURNING (SELECT day FROM tasks LIMIT 1) AS info",
    'WITH old AS (SELECT id FROM tasks) DELETE FROM tasks WHERE 1',
    'DELETE FROM main.tasks WHERE 1',
    "INSERT INTO tasks (id,day) VALUES ('a','2026-12-03')",
  ]) assert.throws(() => compile('-- @actor group\n' + sql), /@actor|scoped|scope|single|key|WHERE/i, sql)

  db.exec(`CREATE TRIGGER others AFTER UPDATE ON tasks BEGIN UPDATE comments SET task='x'; END`)
  assert.throws(() => compile('-- @actor group\nUPDATE tasks SET estimate=1 WHERE 1'), /trigger|additional/)
})

test('a legacy conflict policy cannot replace another actor’s row', t => {
  const { db, compile } = fixture(t)
  db.exec(`DROP TABLE tasks;
    CREATE TABLE tasks(id TEXT PRIMARY KEY, day TEXT UNIQUE ON CONFLICT REPLACE, estimate REAL, "group" TEXT COLLATE NOCASE);
    INSERT INTO tasks VALUES ('a','2026-01-01',0,'home'), ('b','2026-01-02',1,'HOME')`)
  const update = compile('-- @actor group\nUPDATE tasks SET day = :day WHERE id = :id')
  assert.throws(() => db.prepare(update.sql).run('2026-01-02', 'home', 'a'), /UNIQUE/)
  assert.deepEqual(db.prepare('SELECT id FROM tasks ORDER BY id').all().map(row => row.id), ['a', 'b'])
})

test('a cascading foreign key is an additional target of a scoped delete', t => {
  const { db, compile } = fixture(t)
  db.exec(`CREATE UNIQUE INDEX task_ids ON tasks(id);
    DROP TABLE comments;
    CREATE TABLE comments (id TEXT, task TEXT REFERENCES tasks(id) ON DELETE CASCADE, "group" TEXT)`)
  assert.throws(() => compile('-- @actor group\nDELETE FROM tasks WHERE id = :id'), /trigger|additional|single/)
})
