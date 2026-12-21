import init, { type Database, type SAHPoolUtil, type SqlValue, type Sqlite3Static } from '@sqlite.org/sqlite-wasm'
import { directory, type Job, type Reply, type Row } from './protocol.ts'

const path = '/main.sqlite'
const staging = '/source.sqlite'
let sqlite: Promise<Sqlite3Static> | undefined
let pool: SAHPoolUtil | undefined
let connection: Database | undefined
let active = false
let schema = 0
let before = 0
const writes = new Set<string>()
const reads = new Set<string>()
let inside = false

/** Each worker belongs to one file. The caller holds its Web Lock until
 * after close and pauseVfs. A crashed page can briefly retain OPFS handles. */
async function acquire(api: Sqlite3Static, file: string) {
  const folder = await directory(file)
  for (let retry = 0; ; retry++) {
    try {
      if (!pool) {
        const options = {
          directory: folder,
          initialCapacity: 4,
          preserveOnInitFailure: true,
          forceReinitIfPreviouslyFailed: retry > 0,
        }
        pool = await api.installOpfsSAHPoolVfs(options)
      } else {
        await pool.unpauseVfs()
      }
      return pool
    } catch (error) {
      if (retry === 5) throw new Error('Cannot open persistent browser storage for ' + file + '. ' + String(error))
      await new Promise(resolve => setTimeout(resolve, 20 * 2 ** retry))
    }
  }
}

function configure(api: Sqlite3Static, db: Database) {
  db.exec('PRAGMA foreign_keys = ON; PRAGMA temp_store = MEMORY; PRAGMA synchronous = FULL')
  const c = api.capi
  const rc = c.sqlite3_set_authorizer(db, (_, action, table) => {
    if (!inside) return c.SQLITE_OK
    switch (action) {
      case c.SQLITE_TRANSACTION:
      case c.SQLITE_SAVEPOINT:
      case c.SQLITE_ATTACH:
      case c.SQLITE_DETACH:
        return c.SQLITE_DENY
      case c.SQLITE_READ:
        if (table) reads.add(table)
        break
      case c.SQLITE_INSERT:
      case c.SQLITE_DELETE:
      case c.SQLITE_UPDATE:
        if (table) writes.add(table)
        break
    }
    return c.SQLITE_OK
  }, 0)
  if (rc) throw new Error('SQLite could not enable table observation')
}

async function open(api: Sqlite3Static, file: string) {
  if (connection) return connection
  let db: Database
  if (file === ':memory:') db = new api.oo1.DB(':memory:')
  else {
    const vfs = await acquire(api, file)
    const files = vfs.getFileNames()
    if (files.includes(staging)) throw new Error('An import was interrupted. Keep the original backup and import it under a fresh name.')
    if (!files.includes(path)) {
      // SQLocal and some other drivers store a plain file at the root.
      // Never shadow it with an apparently successful but empty database.
      const root = await navigator.storage.getDirectory()
      try {
        await root.getFileHandle(file)
        throw new Error('A plain OPFS file already exists. Close its writers and use importOPFS(' + JSON.stringify(file) + ') first.')
      } catch (error) {
        if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error
      }
    }
    db = new vfs.OpfsSAHPoolDb(path)
  }
  connection = db
  configure(api, db)
  return db
}

function release() {
  active = false
  if (pool) {
    connection?.close()
    connection = undefined
    pool.pauseVfs()
  }
}

function parameter(value: unknown): SqlValue {
  if (value === null || typeof value === 'string' || typeof value === 'number' ||
      typeof value === 'bigint' || value instanceof Uint8Array || value instanceof ArrayBuffer) return value
  throw new TypeError('Expected a bound SQLite value')
}

function execute(api: Sqlite3Static, db: Database, job: Extract<Job, {op: 'run' | 'reads'}>): Row[] {
  if (api.capi.sqlite3_get_autocommit(db)) throw new Error('SQLite rolled back the transaction')
  reads.clear()
  inside = true
  try {
    const stmt = db.prepare(job.query)
    try {
      if (api.capi.sqlite3_sql(stmt).trim() !== job.query.trim()) throw new Error('Expected one SQLite statement')
      if (job.op === 'reads') return Array.from(reads, name => ({ name }))
      if (stmt.parameterCount !== job.args.length) throw new Error('Wrong number of bound SQLite values')
      if (job.args.length) stmt.bind(job.args.map(parameter))
      const rows: Row[] = []
      while (stmt.step()) {
        const row: Record<string, SqlValue> = Object.create(null)
        rows.push(stmt.get(row))
      }
      return rows
    } finally {
      stmt.finalize()
    }
  } finally {
    inside = false
  }
}

async function transfer(api: Sqlite3Static, job: Extract<Job, { op: 'import' | 'export' | 'exists' }>): Promise<Row[]> {
  if (job.op === 'export') {
    const db = await open(api, job.file)
    db.selectValue('SELECT count(*) FROM sqlite_schema')
    return [{ bytes: api.capi.sqlite3_js_db_export(db) }]
  }
  const vfs = await acquire(api, job.file)
  if (job.op === 'exists') {
    const files = vfs.getFileNames()
    return [{ exists: files.includes(path) && !files.includes(staging) }]
  }
  if (vfs.getFileNames().includes(path)) throw new Error('This database already exists. Import into a new file.')
  const source = staging
  let complete = false
  try {
    await vfs.importDb(source, job.bytes)
    const backup = new vfs.OpfsSAHPoolDb(source)
    try {
      if (backup.selectValue('PRAGMA quick_check') !== 'ok') throw new Error('Invalid SQLite backup')
      const target = new vfs.OpfsSAHPoolDb(path)
      try {
        const c = api.capi
        const handle = c.sqlite3_backup_init(target, 'main', backup, 'main')
        if (!handle) throw new Error('SQLite cannot start the import')
        const copied = c.sqlite3_backup_step(handle, -1)
        const result = c.sqlite3_backup_finish(handle)
        if (copied !== c.SQLITE_DONE || result !== c.SQLITE_OK) throw new Error('SQLite could not finish the import')
      } finally {
        target.close()
      }
    } finally {
      backup.close()
    }
    complete = true
  } finally {
    // The open lock is exclusive and there was no target on entry.
    // A failed backup_step (for example a full disk) must not leave a
    // new empty database hiding the failure on the next open.
    const files = vfs.getFileNames()
    if (!complete && files.includes(path) && !vfs.unlink(path))
      throw new Error('Could not discard an incomplete import. Keep the backup and use a fresh name.')
    if (files.includes(source) && !vfs.unlink(source))
      throw new Error('Could not clear the temporary import. Keep the backup and use a fresh name.')
  }
  return []
}

function restore(api: Sqlite3Static, bytes: Uint8Array) {
  if (connection || pool) throw new Error('Open a snapshot in a fresh worker')
  const c = api.capi
  const db = new api.oo1.DB(':memory:')
  try {
    // RESIZEABLE requires SQLite's allocator. FREEONCLOSE transfers
    // ownership to SQLite even when sqlite3_deserialize returns an error.
    const size = bytes.byteLength
    const pointer = c.sqlite3_malloc(size)
    if (!pointer) throw new Error('Not enough memory to open this SQLite backup')
    try {
      api.wasm.heap8u().set(bytes, pointer)
    } catch (error) {
      c.sqlite3_free(pointer)
      throw error
    }
    const rc = c.sqlite3_deserialize(db, 'main', pointer, size, size,
      c.SQLITE_DESERIALIZE_FREEONCLOSE | c.SQLITE_DESERIALIZE_RESIZEABLE)
    if (rc !== c.SQLITE_OK || db.selectValue('PRAGMA quick_check') !== 'ok')
      throw new Error('Invalid SQLite backup')
    configure(api, db)
    connection = db
  } catch (error) {
    db.close()
    throw error
  }
}

async function handle(job: Job): Promise<Reply> {
  const api = await (sqlite ??= init())
  if (job.op === 'snapshot') {
    restore(api, job.bytes)
    return { ok: true, rows: [] }
  }
  if (job.op === 'export' || job.op === 'import' || job.op === 'exists') {
    try {
      return { ok: true, rows: await transfer(api, job) }
    } finally {
      release()
    }
  }
  if (job.op === 'begin') {
    try {
      const db = await open(api, job.file)
      db.exec(job.read ? 'BEGIN' : 'BEGIN IMMEDIATE')
      active = true
      schema = Number(db.selectValue('PRAGMA schema_version'))
      before = db.changes(true)
      writes.clear()
      return { ok: true, rows: [] }
    } catch (error) {
      release()
      throw error
    }
  }
  const db = connection
  if (!active || !db) throw new Error('The transaction ended')
  if (job.op === 'run' || job.op === 'reads') return { ok: true, rows: execute(api, db, job) }
  try {
    if (job.op === 'rollback') return { ok: true, rows: [] }
    if (api.capi.sqlite3_get_autocommit(db)) throw new Error('SQLite rolled back the transaction')
    const ddl = Number(db.selectValue('PRAGMA schema_version')) !== schema
    const changed = db.changes(true) !== before
    db.exec('COMMIT')
    return { ok: true, rows: [], changed: ddl ? '*' : changed ? [...writes] : undefined }
  } finally {
    try {
      if (!api.capi.sqlite3_get_autocommit(db)) db.exec('ROLLBACK')
    } finally {
      release()
    }
  }
}

let queue = Promise.resolve()
globalThis.onmessage = ({ data }: MessageEvent<Job>) => {
  queue = queue.then(() => handle(data)).then(
    result => {
      const bytes = data.op === 'export' && result.ok && result.rows[0]?.bytes
      if (bytes instanceof Uint8Array && bytes.buffer instanceof ArrayBuffer)
        postMessage(result, { transfer: [bytes.buffer] })
      else postMessage(result)
    },
    (error: unknown) => {
      const code = error && typeof error === 'object' && 'resultCode' in error ? Number(error.resultCode) : undefined
      postMessage({ ok: false, message: error instanceof Error ? error.message : String(error), code } satisfies Reply)
    },
  )
}
