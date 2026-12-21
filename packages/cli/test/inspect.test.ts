import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { notes, open } from '../../../examples/notes/generated/mofu.ts'
import type { inspect } from '../src/inspect.ts'

const bin = join(import.meta.dirname, '../src/bin.ts')
function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), 'mofu-inspect-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const path = join(cwd, 'app.sqlite')
  writeFileSync(join(cwd, 'mofu.config.ts'), 'throw Error("should not be loaded")')
  const read = (...flags: string[]) =>
    execFileSync(process.execPath, [bin, 'inspect', '--from', path, ...flags], { cwd, encoding: 'utf8' })
  const json = () => JSON.parse(read('--json')) as ReturnType<typeof inspect>
  return { path, cwd, read, json }
}

test('report counts from one offline file without reading the project or disclosing data', async t => {
  const { path, read, json } = fixture(t)
  {
    await using db = await open(path)
    const home = db.notebook('private-actor')
    await home.insert(notes, { id: 'private-key', title: 'private-note' })
    await home.byKey(notes, 'private-key').update({ title: 'private-edit' })
    await db.notebook('other-private-actor').insert(notes, { id: 'two', title: 'private-name' })
    assert.equal(json().delivery?.pendingWrites, 3)
  }
  const sql = new DatabaseSync(path)
  sql.exec(`INSERT INTO mofu_outcomes(outcome) VALUES ('{"actor":"private-actor","reason":"private-issue"}');
    INSERT INTO mofu_files(actor,id,size,type,made,state)
      VALUES ('private-actor','private-file',1,'text',1,'unsent'),
             ('private-actor','private-upload',1,'text',1,'invalid'),
             ('private-actor','private-ok',1,'text',1,'stored');`)
  sql.close()
  const bytes = readFileSync(path)
  const report = json()
  assert.doesNotMatch(JSON.stringify(report), /private-|mofu_|sqlite_/i)
  assert.doesNotMatch(read(), /private-/)
  assert.match(read(), /3 queued writes/)
  const table = report.tables.find(t => t.name === 'notes')!
  assert.deepEqual(table.key, ['id'])
  assert.ok(table.indexes.includes('notes_by_title'))
  assert.equal(table.search, true)
  assert.equal(table.rows, 2)
  assert.equal(table.tracked, 2)
  assert.equal(table.pendingWrites, 3)
  assert.equal(report.delivery?.pendingUploads, 1)
  assert.equal(report.delivery?.failures, 1)
  assert.equal(report.delivery?.rejectedUploads, 1)
  assert.ok(report.migrations?.includes('0000_baseline'))
  assert.deepEqual(readFileSync(path), bytes)
})

test('before adoption, handle quoted names and composite keys but skip views, virtual and shadow tables', t => {
  const { path, read, json } = fixture(t)
  const sql = new DatabaseSync(path)
  sql.exec(`PRAGMA user_version = 17;
    CREATE TABLE "saved""notes" (title TEXT, event INTEGER, PRIMARY KEY(event,title)) WITHOUT ROWID;
    INSERT INTO "saved""notes" VALUES ('private-note',1);
    CREATE VIEW mofu_client AS SELECT * FROM absent;
    CREATE VIRTUAL TABLE docs USING fts5(body);`)
  sql.close()
  const bytes = readFileSync(path)
  assert.deepEqual(json(), {
    userVersion: 17, delivery: null, migrations: null,
    tables: [{ name: 'saved"notes', rows: 1, key: ['event', 'title'], indexes: [], search: false }],
  })
  assert.match(read(), /No Mofu migration history/)
  assert.deepEqual(readFileSync(path), bytes)
})

test('missing paths and incompatible flags never create an empty database', t => {
  const { path, cwd } = fixture(t)
  for (const flags of [['inspect'], ['inspect', '--from', path], ['inspect', '--watch'], ['pull', '--json', '--from', path]]) {
    assert.equal(spawnSync(process.execPath, [bin, ...flags], { cwd }).status, 2)
    assert.equal(existsSync(path), false)
  }
})
