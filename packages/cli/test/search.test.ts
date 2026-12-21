import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { integer, schema, table, text, type SchemaIR } from '@mofu-sync/definition/schema'
import { actorSchema, difference, verifyDatabase } from '../src/migrations.ts'
import { searchPlan, verifySearch } from '../src/search.ts'

test('a text index requires validated, named plain text columns and a stable key', () => {
  const fields = { id: integer(), owner: text(), title: text() }
  const indexed = (columns: (keyof typeof fields)[]) =>
    schema({ docs: table(fields, { key: 'id', sync: 'owner', search: { columns } }) })
  assert.throws(() => indexed([]), /search requires/)
  assert.throws(() => indexed(['title', 'title']), /duplicate/)
  assert.throws(() => indexed(['id']), /plain text/)
  assert.throws(() => indexed(['owner']), /plain text/)
  assert.throws(() => schema({ docs: table(fields, { key: [], search: { columns: ['title'] } }) }), /non-null primary key/)
  const shared = indexed(['title'])
  assert.equal(shared.tables[0]?.search?.tokenizer, 'unicode61')
  assert.equal(actorSchema(shared, 'owner').tables[0]?.search, undefined)
  assert.throws(() => schema({ docs: table(fields, { key: 'id', search: {
    columns: ['title'],
    // @ts-expect-error tokenizer names must be portable, never fragments of SQL
    tokenizer: "trigram'); DROP TABLE docs;--",
  } }) }), /tokenizer/)
})

test('upgrade an existing WITHOUT ROWID table, rebuild on edits and renames, remove only the index', (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(`CREATE TABLE docs (
    "group" TEXT NOT NULL, code INTEGER NOT NULL, "from" TEXT NOT NULL, detail TEXT,
    PRIMARY KEY("group",code)
  ) WITHOUT ROWID;
  INSERT INTO docs VALUES ('a',1,'Café Central',NULL), ('b',1,'Station','Café au lait');`)
  const fields = { group: text(), code: integer(), from: text(), detail: text().nullable() }
  const base = schema({ docs: table(fields, { key: ['group', 'code'] }) })
  const words = schema({ docs: table(fields, { key: ['group', 'code'], search: { columns: ['from', 'detail'] } }) })
  const partial = schema({ docs: table(fields, { key: ['group', 'code'], search: { columns: ['from'], tokenizer: 'trigram' } }) })
  const step = (before: SchemaIR, after: SchemaIR) => verifyDatabase(db, after, [
    { name: 'search', checksum: '', statements: difference(before, after) },
  ])
  step(base, words)
  const results = (current: SchemaIR, term: string) => db
    .prepare('SELECT "group" FROM docs WHERE ' + searchPlan(current.tables[0]!).match + ' ORDER BY 1')
    .all(term).map(row => row.group)
  assert.deepEqual(results(words, '"cafe"*'), ['a', 'b'])
  assert.deepEqual(results(words, '"cafe cen"*'), ['a'])
  db.exec("INSERT OR REPLACE INTO docs VALUES('b',1,'Tea',NULL); VACUUM")
  assert.deepEqual(results(words, '"cafe"*'), ['a'])
  db.exec("UPDATE docs SET code=2, detail='Central Park' WHERE code=1")
  assert.deepEqual(results(words, '"central"*'), ['a', 'b'])
  step(words, partial)
  assert.deepEqual(results(partial, '"entr"'), ['a'])
  db.exec("BEGIN; DELETE FROM docs; ROLLBACK")
  assert.deepEqual(results(partial, '"entr"'), ['a'])
  const moved = schema({ letters: table(
    { group: text(), code: integer(), heading: text(), detail: text().nullable() },
    { key: ['group', 'code'], search: { columns: ['heading'] } },
  ) })
  verifyDatabase(db, moved, [{ name: 'rename', checksum: '', statements: difference(partial, moved, [
    { from: 'docs', to: 'letters' }, { table: 'docs', from: 'from', to: 'heading' },
  ]) }])
  const noIndex = structuredClone(moved)
  delete noIndex.tables[0]!.search
  step(moved, noIndex)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM letters').get()?.n, 2)
  assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_schema WHERE name GLOB '_mofu_search_*'").get()?.n, 0)
  assert.throws(() => verifySearch(db, moved.tables[0]!), /search index/)
})
