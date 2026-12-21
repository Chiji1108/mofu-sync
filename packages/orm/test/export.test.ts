import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { backup } from '../../../examples/notes/backup.ts'
import { open, notes } from '../../../examples/notes/generated/mofu.ts'
import { sqlite } from '../src/node.ts'

test('export takes its place in the transaction queue and does not miss committed WAL pages', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'mofu-export-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const file = join(folder, 'notes.sqlite')
  const raw = new DatabaseSync(file)
  raw.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; PRAGMA user_version=18;')
  const adapter = sqlite(raw)
  const db = await open({ database: adapter })
  const book = db.notebook('work')
  await book.insert(notes, { id: 'one', title: 'Before', draft: 'Private', preview: new Uint8Array([0, 255]) })
  const writing = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const change = book.transaction(async tx => {
    await tx.byKey(notes, 'one').update({ title: 'On time' })
    writing.resolve()
    await finish.promise
    await tx.insert(notes, { id: 'two', title: '東京駅' })
  })
  await Promise.race([writing.promise, change])
  const exported = db.export()
  const after = book.insert(notes, { id: 'three', title: 'Later' })
  finish.resolve()
  const [bytes] = await Promise.all([exported, change, after])
  assert.equal(await book.from(notes).count(), 3)
  assert.equal((await db.delivery().get()).writes, 4)
  assert.equal(raw.prepare('PRAGMA journal_mode').get()!.journal_mode, 'wal')
  await db.close()
  await assert.rejects(db.export(), /closed/)
  await adapter.close()
  raw.close()

  const restored = new DatabaseSync(':memory:')
  restored.deserialize(bytes)
  assert.equal(restored.prepare('PRAGMA integrity_check').get()!.integrity_check, 'ok')
  assert.equal(restored.prepare('PRAGMA user_version').get()!.user_version, 18)
  assert.deepEqual(restored.prepare('SELECT title FROM notes ORDER BY id').all().map(row => row.title), ['On time', '東京駅'])
  restored.close()

  const destination = join(folder, 'backup.sqlite')
  writeFileSync(destination, bytes)
  await using copy = await open(destination)
  const saved = await copy.notebook('work').find(notes, 'one')
  assert.equal(saved?.draft, 'Private')
  assert.deepEqual(saved?.preview, new Uint8Array([0, 255]))
  assert.equal(await copy.notebook('work').from(notes).where(notes.search('東京駅')).count(), 1)
  // Two inserts and the edit of 'one' preceded the export.
  assert.equal((await copy.delivery().get()).writes, 3)
})

test('export works from an in-memory app and explains unsupported custom adapters', async () => {
  await using db = await open(':memory:')
  await db.insert(notes, { id: 'local', title: 'No login' })
  const backup = await db.export()
  const blob = new Blob([backup])
  assert.equal(await blob.slice(0, 15).text(), 'SQLite format 3')
  await using adapter = sqlite()
  await using borrowed = await open({ database: { ...adapter, export: undefined } })
  await assert.rejects(borrowed.export(), /adapter.*backup/)
})

test('a saved driver callback cannot write into a later transaction', async () => {
  await using adapter = sqlite()
  const escaped = await adapter.transaction(async (sql) => {
    await sql('CREATE TABLE entries(body TEXT)')
    return sql
  })
  await adapter.transaction(async (sql) => {
    await assert.rejects(escaped("INSERT INTO entries VALUES ('escaped')"), /transaction ended/)
    assert.equal((await sql('SELECT count(*) AS n FROM entries'))[0]?.n, 0)
  })
})

test('the documented Node backup checks integrity and cannot overwrite earlier exports', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'mofu-backup-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const file = join(folder, 'backup.sqlite')
  await using db = await open(':memory:')
  await db.insert(notes, { id: 'local', title: 'Before' })
  await backup(db, file)
  await db.byKey(notes, 'local').update({ title: 'Later' })
  await assert.rejects(backup(db, file), { code: 'EEXIST' })
  await using restored = await open(file)
  assert.equal((await restored.find(notes, 'local'))?.title, 'Before')
})
