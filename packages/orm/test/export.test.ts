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

test('a callback cannot enqueue a nested operation behind itself, including after await', { timeout: 4_000 }, async () => {
  await using db = await open(':memory:')
  const home = db.notebook('work')
  const message = /transaction callback.*tx.*reader/i
  await assert.rejects(home.transaction(async tx => {
    await tx.insert(notes, { id: 'one', title: 'ROLLBACK' })
    await home.find(notes, 'one')
  }), message)
  assert.equal(await home.find(notes, 'one'), undefined)
  await assert.rejects(home.request(async reader => {
    await reader.from(notes).count()
    return home.from(notes).all()
  }).get(), message)
  await assert.rejects(home.atomic(async () => db.export()), message)
  await assert.rejects(db.transaction(async () => db.close()), message)
  await home.insert(notes, { id: 'two', title: 'Still usable' })
  assert.equal((await home.find(notes, 'two'))?.title, 'Still usable')
})

test('calls from an independent task queue normally and a child can reenter after commit', { timeout: 4_000 }, async () => {
  await using db = await open(':memory:')
  await using peer = await open(':memory:')
  const ready = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const after = Promise.withResolvers<void>()
  const change = db.transaction(async tx => {
    await peer.insert(notes, { id: '1', title: 'Other connection' })
    assert.equal(await peer.from(notes).count(), 1)
    const later = after.promise.then(() => db.find(notes, '1'))
    ready.resolve()
    await resume.promise
    await tx.insert(notes, { id: '1', title: 'Now committed' })
    return { later }
  })
  await Promise.race([ready.promise, change])
  const waiting = db.find(notes, '1')
  resume.resolve()
  const { later } = await change
  after.resolve()
  assert.equal((await waiting)?.title, 'Now committed')
  assert.deepEqual(await later, await waiting)
})

test('a snapshot is an independent writable in-memory copy, even with a WAL header', async () => {
  await using original = await open(':memory:')
  await original.insert(notes, { id: '1', title: 'Before' })
  const backup = await original.export()
  backup[18] = backup[19] = 2
  const buffer = Buffer.concat([Buffer.alloc(30), backup]).subarray(30)
  const pristine = buffer.slice().toString('hex')
  await using first = await open({ snapshot: buffer })
  assert.equal((await first.find(notes, '1'))?.title, 'Before')
  await first.byKey(notes, '1').update({ title: 'After', preview: new Uint8Array(1024 * 1024) })
  await using second = await open({ snapshot: new Blob([await first.export()]) })
  assert.equal((await second.find(notes, '1'))?.preview?.byteLength, 1024 * 1024)
  assert.equal((await original.find(notes, '1'))?.title, 'Before')
  assert.equal(buffer.toString('hex'), pristine)
  await assert.rejects(open({ snapshot: backup.subarray(0, -1) }), /complete SQLite backup/)
  // @ts-expect-error A backup copy cannot be used as a second syncing device.
  await assert.rejects(open({ snapshot: backup, server: 'https://example.com', identity: 'x' }), /local memory copy/)
  const broken = backup.slice()
  broken[100] = 0
  await assert.rejects(open({ snapshot: broken }), /backup|malformed|database/i)
  await using again = await open({ snapshot: backup })
  assert.equal((await again.find(notes, '1'))?.title, 'Before')
})
