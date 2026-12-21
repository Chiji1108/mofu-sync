import './report.ts'
import { browser, databaseExists, deleteDatabase, importDatabase, importOPFS } from '../src/index.ts'

const out = document.querySelector('#out')!
const say = (value: string) => { out.textContent += value + '\n' }
const check = (ok: unknown, message: string) => {
  if (!ok) throw new Error(message)
}
async function run() {
  const file = crypto.randomUUID() + '.sqlite'
  const second = file + '-import'
  const a = browser(file)
  const b = browser(file)
  const start = performance.now()
  const row = await a.transaction(async sql => {
    await sql('CREATE TABLE notes(id TEXT PRIMARY KEY, body TEXT NOT NULL) WITHOUT ROWID')
    return (await sql('INSERT INTO notes VALUES (?, ?) RETURNING *', ['id', '☕️']))[0]
  })
  check(row?.body === '☕️', 'returning')
  say('created in ' + Math.round(performance.now()-start) + 'ms')
  const seen = Promise.withResolvers<void>()
  const stop = b.observe!(['notes'], seen.resolve)
  await a.transaction(sql => sql('UPDATE notes SET body=?', ['New']))
  await seen.promise
  stop()
  check((await b.transaction(sql => sql('SELECT * FROM notes')))[0]?.body === 'New', 'other worker')
  say('cross-worker updates')
  await a.transaction(sql => sql('CREATE TABLE counter(id INTEGER PRIMARY KEY, n INTEGER)'))
  await a.transaction(sql => sql('INSERT INTO counter VALUES(1, 0)'))
  const increments = Array.from({length: 24}, (_, i) => (i % 2 ? a : b).transaction(async sql => {
    const n = (await sql('SELECT n FROM counter'))[0]!.n
    await sql('UPDATE counter SET n=?', [Number(n)+1])
  }))
  await Promise.all(increments)
  check((await b.transaction(sql => sql('SELECT n FROM counter')))[0]?.n === 24, 'lost update')
  check(await deleteDatabase(file).then(() => false, () => true), 'deleting an open file')
  say('concurrent read/modify/write')
  const backup = await a.export()
  await Promise.all([a.close(), b.close()])
  const crashed = browser(file)
  const started = Promise.withResolvers<void>()
  const pending = crashed.transaction(async sql => {
    await sql('PRAGMA cache_size=2')
    await sql("UPDATE notes SET body='uncommitted'")
    await sql('CREATE TABLE pressure AS SELECT randomblob(262144) AS contents')
    started.resolve()
    await new Promise(() => {})
  })
  const refused = pending.then(() => false, () => true)
  await Promise.race([started.promise, pending])
  await crashed.close({ force: true })
  check(await refused, 'force close')
  const recovered = browser(file)
  await recovered.transaction(async sql => {
    check((await sql('PRAGMA integrity_check'))[0]?.integrity_check === 'ok', 'interrupted database')
    check((await sql('SELECT * FROM notes'))[0]?.body === 'New', 'uncommitted value was visible')
    check(!(await sql("SELECT name FROM sqlite_schema WHERE name = 'pressure'")).length, 'uncommitted table')
  })
  await recovered.close()
  say('interrupted transaction recovered')
  await importDatabase(second, backup)
  check(await importDatabase(second, backup).then(() => false, () => true), 'overwriting an existing file')
  const c = browser(second)
  check((await c.transaction(sql => sql('SELECT * FROM notes')))[0]?.body === 'New', 'import')
  await c.close()
  await Promise.all([deleteDatabase(file), deleteDatabase(second)])
  check(!(await databaseExists(file)), 'file was not deleted')
  say('export and import')
  const old = file + '-original'
  const root = await navigator.storage.getDirectory()
  async function put(name: string, bytes: Uint8Array) {
    const writer = await (await root.getFileHandle(name, { create: true })).createWritable()
    await writer.write(new Uint8Array(bytes))
    await writer.close()
  }
  await put(old, backup)
  const accidental = browser(old)
  check(await accidental.transaction(sql => sql('SELECT 1')).then(() => false, e => String(e).includes('importOPFS')), 'shadowed plain file')
  await accidental.close()
  await put(old + '-wal', new Uint8Array([1]))
  check(await importOPFS(old).then(() => false, e => String(e).includes('standalone')), 'imported an open WAL')
  await root.removeEntry(old + '-wal')
  await importOPFS(old)
  const adopted = browser(old)
  check((await adopted.transaction(sql => sql('SELECT n FROM counter')))[0]?.n === 24, 'old database')
  await adopted.close()
  await deleteDatabase(old)
  const original = new Uint8Array(await (await (await root.getFileHandle(old)).getFile()).arrayBuffer())
  check(original.length === backup.length && backup.every((b, i) => b === original[i]), 'modified original file')
  await root.removeEntry(old)
  say('existing OPFS database preserved')
}

run().then(() => {out.textContent += 'all passed'}, error => {out.textContent += String(error) + ' failed'})
