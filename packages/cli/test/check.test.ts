import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { test, type TestContext } from 'node:test'
import { boolean, integer, rowId, schema, table, text } from '@mofu-sync/definition/schema'
import { checkedHistory, difference, history, verifyDatabase, writeMigration } from '../src/migrations.ts'
import { introspect, pull } from '../src/pull.ts'

function temp(t: TestContext) {
  const root = mkdtempSync(tmpdir() + '/mofu-migrate-')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test('adopt a populated SQLite file without touching it. Require explicit SQL to remap old keys', (t) => {
  const root = temp(t)
  const file = root + '/notes.sqlite'
  const db = new DatabaseSync(file)
  db.exec(
    "CREATE TABLE lists (id INTEGER PRIMARY KEY,name TEXT NOT NULL); INSERT INTO lists VALUES(1,'Groceries'); PRAGMA user_version=42",
  )
  db.close()
  const before = readFileSync(file)
  const pulled = pull(file, root + '/mofu.config.ts')
  assert.match(pulled.warnings.join(), /integer row ID/)
  assert.deepEqual(readFileSync(file), before)
  assert.throws(() => pull(file, root + '/mofu.config.ts'), /exists/)
  const dir = root + '/migrations'
  const ir = schema({ lists: table({ id: text(), name: text() }, { key: 'id', sync: 'person' }) })
  assert.throws(() => writeMigration(dir, ir, 'sync'), /Cannot safely migrate/)
  const sql = (person: string, type = 'text') =>
    [
      'ALTER TABLE lists RENAME TO old_lists;',
      `CREATE TABLE lists (id ${type} PRIMARY KEY NOT NULL,name TEXT NOT NULL,person TEXT);`,
      `INSERT INTO lists SELECT 'first-'||id, name, ${person} FROM old_lists;`,
      'DROP TABLE old_lists;',
    ].join('\n-- mofu:next\n')
  const write = (script: string) => writeMigration(dir, ir, 'sync', undefined, script)
  assert.throws(() => write(sql('"person"')), /no such column/)
  assert.throws(() => write(sql('null', 'integer')), /Different type/)
  assert.throws(() => write('COMMIT;'), /transaction/)
  assert.throws(() => write('DROP TABLE lists; CREATE TABLE other(id integer);'), /separate SQL/)
  assert.equal(existsSync(dir + '/0001_sync'), false)
  assert.equal(write(sql('null')), '0001_sync')
  const plan = checkedHistory(dir, ir)
  assert.equal(plan.device.length, 2)
  assert.equal(plan.actors.person?.length, 1)
  const device = new DatabaseSync(file)
  for (const statement of plan.device[1]!.statements) device.exec(statement)
  assert.deepEqual({ ...device.prepare('select * from lists').get() }, { id: 'first-1', name: 'Groceries', person: null })
  assert.equal(device.prepare('PRAGMA user_version').get()?.user_version, 42)
  device.close()
})

test('check device and actor migrations. Simple additions are safe. Altering prior SQL changes the receipt', (t) => {
  const dir = temp(t)
  const initial = schema({ tasks: table({ id: text(), done: integer({ default: 0 }) }, { key: 'id', sync: 'room' }) })
  const next = schema({
    tasks: table(
      { id: text(), done: boolean({ default: false }), title: text({ nullable: true }) },
      { key: 'id', sync: 'room', indexes: { by_title: ['title'] } },
    ),
  })
  assert.deepEqual(difference(initial, next), [
    'ALTER TABLE "tasks" ADD COLUMN "title" TEXT',
    'CREATE INDEX "by_title" ON "tasks" ("title")',
  ])
  writeMigration(dir, initial, 'initial')
  assert.throws(() => checkedHistory(dir, next), /schema has changed/)
  writeMigration(dir, next, 'edit')
  const receipt = checkedHistory(dir, next).device[1]!.checksum
  const path = dir + '/0001_edit/device.sql'
  writeFileSync(path, readFileSync(path, 'utf8') + '\n')
  assert.notEqual(history(dir).device[1]!.checksum, receipt)
  writeFileSync(dir + '/0001_edit/actor-room.sql', 'ALTER TABLE tasks ADD COLUMN title TEXT;')
  assert.throws(() => checkedHistory(dir, next), /index "by_title"/)
})

test('the preview includes committed WAL frames, rejects unsafe changes and never touches the original database', async (t) => {
  const { preview } = await import('../src/preview.ts')
  const root = temp(t)
  const file = root + '/wal.sqlite'
  const db = new DatabaseSync(file)
  t.after(() => db.close())
  db.exec(`PRAGMA journal_mode=WAL;
    PRAGMA wal_autocheckpoint=0;
    PRAGMA user_version=84;
    CREATE TABLE lists(id TEXT NOT NULL PRIMARY KEY, label TEXT NOT NULL, checked INTEGER NOT NULL);
    INSERT INTO lists VALUES ('id','private label',1)`)
  const dir = root + '/migrations'
  pull(file, root + '/mofu.config.ts')
  const ir = schema({ lists: table({ id: text(), label: text(), checked: boolean() }, { key: 'id', sync: 'account' }) })
  writeMigration(dir, ir, 'share')
  const h = checkedHistory(dir, ir)
  const blank = root + '/blank.sqlite'
  new DatabaseSync(blank).close()
  assert.deepEqual((await preview(blank, h)).applied, ['0000_baseline', '0001_share'])
  const elsewhere = new DatabaseSync(blank)
  elsewhere.exec('CREATE TABLE other(id INTEGER PRIMARY KEY)')
  elsewhere.close()
  await assert.rejects(preview(blank, h), /baseline at "lists"/)
  const before = readFileSync(file),
    log = readFileSync(file + '-wal')
  const result = await preview(file, h)
  assert.deepEqual(result, { applied: ['0001_share'], tables: [{ name: 'lists', from: 1, to: 1 }], userVersion: 84 })
  assert.deepEqual(await preview(file, h, { preserveData: true }), result)
  assert.deepEqual(readFileSync(file), before)
  assert.deepEqual(readFileSync(file + '-wal'), log)
  const modified = structuredClone(h)
  modified.device[1]!.statements.push('DELETE FROM lists')
  await assert.rejects(preview(file, modified), /lose 1 row /)
  const assigned = structuredClone(h)
  assigned.device[1]!.statements.push("UPDATE lists SET account='one'")
  await assert.rejects(preview(file, assigned), /already has rows assigned/)
  db.exec('UPDATE lists SET checked=3')
  await assert.rejects(preview(file, h), (error) => {
    assert.match(String(error), /"lists"."checked".*incompatible with boolean/)
    assert.doesNotMatch(String(error), /private label/)
    return true
  })
  assert.equal(db.prepare('SELECT label FROM lists').get()?.label, 'private label')
  assert.equal(db.prepare("SELECT * FROM sqlite_schema WHERE name GLOB 'mofu_*'").get(), undefined)
  db.exec('ALTER TABLE lists ADD COLUMN value TEXT')
  await assert.rejects(preview(file, h), /baseline at "lists"/)
})

test('strict rehearsal notices value, storage type and duplicate changes hidden by equal row counts', async (t) => {
  const { preview } = await import('../src/preview.ts')
  const root = temp(t)
  const file = root + '/app.sqlite'
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE texts(id INTEGER PRIMARY KEY, value TEXT COLLATE NOCASE, data BLOB);
    CREATE TABLE log("cached value" TEXT, units NUMERIC, generated TEXT AS (upper("cached value")));
    INSERT INTO texts VALUES(4, 'Private', x'00ff'), (8, 'Other', NULL);
    INSERT INTO log VALUES('secret', 2), ('secret', 2), ('more', NULL)`)
  db.close()
  const before = readFileSync(file)
  pull(file, root + '/mofu.config.ts')
  const h = history(root + '/migrations')
  const check = (...statements: string[]) =>
    preview(
      file,
      {
        ...h,
        device: [...h.device, { name: '0001_import', checksum: '', statements }],
      },
      { preserveData: true },
    )
  await check("INSERT INTO log VALUES ('secret', 2)")
  await check('ALTER TABLE texts ADD COLUMN new_column TEXT')
  for (const statement of [
    'UPDATE texts SET value=lower(value) WHERE id=4',
    "UPDATE texts SET value=CASE id WHEN 4 THEN 'Other' ELSE 'Private' END",
    "UPDATE texts SET data=x'00fe' WHERE id=4",
    'UPDATE log SET "cached value"=\'more\' WHERE rowid=1',
    'UPDATE log SET units=0 WHERE units IS NULL',
  ]) {
    await assert.rejects(check(statement), (error) => {
      assert.match(String(error), /original row/)
      assert.doesNotMatch(String(error), /secret|Private|00ff/i)
      return true
    })
  }
  await assert.rejects(check('ALTER TABLE log DROP COLUMN generated'), /generated/)
  await assert.rejects(check('ALTER TABLE log RENAME COLUMN units TO n'), /units/)
  // Numeric affinity stores these as integers. After a REAL rebuild
  // SQLite considers the values equal but an SDK sees another type.
  await assert.rejects(
    check(
      'ALTER TABLE log RENAME TO previous',
      'CREATE TABLE log("cached value" TEXT, units REAL, generated TEXT AS (upper("cached value")))',
      'INSERT INTO log SELECT "cached value", units FROM previous',
      'DROP TABLE previous',
    ),
    /2 original rows/,
  )
  assert.deepEqual(readFileSync(file), before)
})

test('the migration preview checks foreign keys and receipts', async (t) => {
  const { preview } = await import('../src/preview.ts')
  const root = temp(t)
  const file = root + '/items.sqlite'
  const db = new DatabaseSync(file)
  t.after(() => db.close())
  db.exec(`PRAGMA foreign_keys=OFF;
    CREATE TABLE lists(id TEXT NOT NULL PRIMARY KEY);
    CREATE TABLE items(id INTEGER PRIMARY KEY DESC,label TEXT UNIQUE,list TEXT REFERENCES lists(id));
    INSERT INTO items(id,label,list) VALUES (1,'value','missing')`)
  const { warnings } = pull(file, root + '/mofu.config.ts')
  assert.match(warnings.join(), /permits NULL/)
  assert.match(warnings.join(), /UNIQUE/)
  const h = history(root + '/migrations')
  await assert.rejects(preview(file, h), /foreign_key_check/)
  db.exec("INSERT INTO lists VALUES('missing')")
  assert.equal((await preview(file, h)).applied.length, 0)
  db.exec(
    "CREATE TABLE mofu_migrations(name TEXT PRIMARY KEY, checksum TEXT); INSERT INTO mofu_migrations VALUES('other','different')",
  )
  await assert.rejects(preview(file, h), /Different migration history/)
})

test('portable CHECKs and incremental guards preserve app objects and diagnose existing rows privately', async t => {
  const { preview } = await import('../src/preview.ts')
  const root = temp(t)
  const dir = root + '/migrations'
  const file = root + '/work.sqlite'
  const db = new DatabaseSync(file)
  db.exec(`
    CREATE TABLE items (id TEXT PRIMARY KEY NOT NULL, label TEXT NOT NULL, qty INTEGER);
    CREATE INDEX app_label ON items(label);
    CREATE VIEW titles AS SELECT label FROM items;
    CREATE TRIGGER touch AFTER INSERT ON items BEGIN UPDATE items SET label=trim(label) WHERE id=NEW.id; END;
    INSERT INTO items VALUES ('a','private name',NULL),('b','another secret',1),('c','🐈🐈',0);
  `)
  db.close()
  pull(file, root + '/mofu.config.ts')
  const before = readFileSync(file)
  const imported = history(dir).schema
  const withRules = (max: number) => schema({ items: table({
    id: text(), label: text().min(1).max(max), qty: integer().positive().nullable(),
  }, { key: 'id', indexes: { app_label: ['label'] } }) })
  const guarded = withRules(5)
  writeMigration(dir, guarded, 'guards')
  const h = checkedHistory(dir, guarded)
  await assert.rejects(preview(file, h), e => {
    assert.match(String(e), /"items"."label" violates maxLength in 2 rows/)
    assert.match(String(e), /"qty" violates exclusiveMinimum in 1 row/)
    assert.doesNotMatch(String(e), /private|secret/)
    return true
  })
  assert.deepEqual(readFileSync(file), before)
  const edit = new DatabaseSync(file)
  edit.exec("UPDATE items SET label='猫', qty=1")
  edit.close()
  const good = readFileSync(file)
  assert.deepEqual((await preview(file, h, { preserveData: true })).applied, ['0001_guards'])
  assert.deepEqual(readFileSync(file), good)
  for (const mode of ['existing', 'new']) {
    using db = new DatabaseSync(mode === 'new' ? ':memory:' : file)
    const statements = mode === 'new' ? difference({ version: 1, tables: [] }, guarded) : difference(imported, guarded)
    for (const statement of statements) db.exec(statement)
    if (mode === 'existing') {
      assert.equal(db.prepare('SELECT count(*) AS n FROM titles').get()?.n, 3)
      assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name IN ('touch','app_label')").get()?.n, 2)
    } else assert.match(statements[0]!, /CONSTRAINT "mofu:maxLength:items.label" CHECK/)
    db.exec("INSERT INTO items VALUES ('test','🐈🐈🐈🐈🐈',NULL)")
    assert.throws(() => db.exec("UPDATE items SET label='🐈🐈🐈🐈🐈🐈'"), /mofu:maxLength:items.label/)
    assert.throws(() => db.exec("INSERT INTO items VALUES ('n','ok',0)"), /mofu:exclusiveMinimum:items.qty/)
    assert.throws(() => db.exec("UPDATE items SET label=char(0)"), /mofu:unicode:items.label/)
    assert.throws(() => db.exec("UPDATE items SET qty=1.25"), /mofu:type:items.qty/)
    db.exec("UPDATE items SET label='new'")
    for (const statement of difference(guarded, withRules(3))) db.exec(statement)
    assert.throws(() => db.exec("INSERT INTO items VALUES ('f','four',2)"), /mofu:maxLength/)
  }
  assert.throws(() => difference(guarded, withRules(6)), /reviewed table rebuild/)
})

test('pull calls out conflicting policies on imported tables and preserves their original DDL', t => {
  const dir = temp(t)
  const file = dir + '/conflicts.sqlite'
  using db = new DatabaseSync(file)
  db.exec(`
    CREATE TABLE terms (
      id TEXT PRIMARY KEY ON /* key */ CONFLICT replace NOT NULL,
      term TEXT NOT NULL ON CONFLICT IGNORE UNIQUE ON CONFLICT REPLACE
    );
    CREATE TABLE emails (
      id TEXT PRIMARY KEY NOT NULL,
      value TEXT DEFAULT 'on conflict replace' -- ON CONFLICT REPLACE
    );
    INSERT INTO terms VALUES ('first','Tea');
  `)
  const { warnings } = pull(file, dir + '/mofu.config.ts')
  const matches = warnings.filter(w => w.includes('OR ABORT'))
  assert.equal(matches.length, 2)
  assert.match(matches[0]!, /"terms" uses ON CONFLICT REPLACE/)
  assert.match(matches[1]!, /"terms" uses ON CONFLICT IGNORE/)
  assert.match(readFileSync(dir + '/migrations/0000_baseline/device.sql', 'utf8'), /UNIQUE ON CONFLICT REPLACE/)
  assert.equal(db.prepare('SELECT term FROM terms').get()?.term, 'Tea')
})

test('pull explains when an existing primary key has different equality from sync', t => {
  const dir = temp(t)
  const file = dir + '/no-case.sqlite'
  const db = new DatabaseSync(file)
  db.exec('CREATE TABLE titles (id TEXT PRIMARY KEY NOT NULL COLLATE NOCASE, name TEXT NOT NULL)')
  db.close()
  const config = dir + '/mofu.config.ts'
  const result = pull(file, config)
  assert.ok(result.warnings.some(warning => warning.includes('NOCASE') && warning.includes('BINARY')))
  assert.match(readFileSync(dir + '/migrations/0000_baseline/device.sql', 'utf8'), /COLLATE NOCASE/)
})

test('pull only recognizes a SQLite rowid alias and rejects false claims in reviewed SQL', t => {
  const root = temp(t)
  const file = root + '/ids.sqlite'
  using db = new DatabaseSync(file)
  db.exec(`
    CREATE TABLE auto (id INTEGER PRIMARY KEY);
    CREATE TABLE another (id INTEGER, PRIMARY KEY(id DESC));
    CREATE TABLE descending (id INTEGER PRIMARY KEY DESC);
    CREATE TABLE ordinary (id INT PRIMARY KEY NOT NULL);
    CREATE TABLE composite (id INTEGER, stamp TEXT, PRIMARY KEY(id,stamp));
    CREATE TABLE compact (id INTEGER PRIMARY KEY) WITHOUT ROWID;
  `)
  pull(file, root + '/mofu.config.ts')
  const definition = readFileSync(root + '/mofu.schema.ts', 'utf8')
  assert.equal(definition.match(/rowId\(\)/g)?.length, 2)
  const description = history(root + '/migrations').schema
  assert.deepEqual(description.tables.filter(t => t.columns[0]?.generated).map(t => t.name), ['auto', 'another'])
  for (const name of ['descending', 'ordinary', 'compact']) {
    const mismatch = schema({ [name]: table({ id: rowId() }, { key: 'id' }) })
    assert.throws(() => verifyDatabase(db, mismatch, []), /alias for SQLite rowid/)
  }
})

test('pull infers single-column references from SQLite without changing keys or database constraints', t => {
  const root = temp(t)
  const file = root + '/reading.sqlite'
  using db = new DatabaseSync(file)
  db.exec(`
    CREATE TABLE reviews(id INTEGER PRIMARY KEY, writer TEXT NOT NULL DEFAULT 'anon' REFERENCES users(name),
      book INTEGER REFERENCES Books ON DELETE CASCADE);
    CREATE TABLE books(id INTEGER PRIMARY KEY, previous INTEGER REFERENCES books(id));
    CREATE TABLE users(name TEXT NOT NULL PRIMARY KEY) WITHOUT ROWID;
    INSERT INTO books VALUES(0, NULL);
    INSERT INTO users VALUES('anon');
    INSERT INTO reviews(book) VALUES(0);
  `)
  const before = readFileSync(file)
  pull(file, root + '/mofu.config.ts')
  assert.deepEqual(readFileSync(file), before)
  const text = readFileSync(root + '/mofu.schema.ts', 'utf8')
  assert.match(text, /"book": ref\("books"\)\.nullable\(\)/)
  assert.match(text, /"writer": ref\("users"\)\.default\("anon"\)/)
  assert.match(text, /"previous": ref\("books"\)\.nullable\(\)/)
  const baseline = history(root + '/migrations')
  assert.match(baseline.device[0]!.statements.join(), /ON DELETE CASCADE/)
  assert.equal(baseline.schema.tables[0]?.columns[2]?.kind, 'integer')
  assert.equal(baseline.schema.tables[0]?.columns[2]?.references, 'books')
  assert.equal(db.prepare('SELECT book FROM reviews').get()?.book, 0)
})

test('pull explains foreign keys that need review and leaves their DDL intact', t => {
  const file = temp(t) + '/related.sqlite'
  using db = new DatabaseSync(file)
  db.exec(`
    CREATE TABLE categories(id TEXT NOT NULL COLLATE NOCASE PRIMARY KEY);
    CREATE TABLE names(id TEXT PRIMARY KEY);
    CREATE TABLE sections(a TEXT NOT NULL, b TEXT NOT NULL, PRIMARY KEY(a,b));
    CREATE TABLE books(id INTEGER PRIMARY KEY, code TEXT UNIQUE);
    CREATE TABLE links(id INTEGER PRIMARY KEY, a TEXT, b TEXT,
      code TEXT REFERENCES books(code), title TEXT REFERENCES names(id),
      category TEXT REFERENCES categories, wrong TEXT REFERENCES books(id),
      twice INTEGER REFERENCES books REFERENCES books,
      FOREIGN KEY(a,b) REFERENCES sections(a,b));
  `)
  const { schema, warnings, baseline } = introspect(file)
  assert.equal(schema.tables.at(-1)!.columns.some(c => c.references !== undefined), false)
  for (const reason of [/composite/i, /multiple foreign keys/i, /collation/i, /nullable/i, /storage/i, /single primary key/i])
    assert.match(warnings.join('\n'), reason)
  assert.match(baseline.at(-1)!.sql, /REFERENCES sections/)
})
