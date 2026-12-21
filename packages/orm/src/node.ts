import { AsyncLocalStorage } from 'node:async_hooks'
import { constants, DatabaseSync, type SQLInputValue } from 'node:sqlite'
import type { Database, Run } from '@mofu-sync/client'
import { backupBytes } from '@mofu-sync/client/backup'
import { reentry, statement } from './statement.ts'

// Never replace the host's authorizer on a caller-supplied connection.
// Preparing a SELECT reports reads in subqueries and views, including
// count(*) and covering indexes. Do this synchronously on the snapshot.
function readTables(db: DatabaseSync, query: string): string[] {
  const names = new Set<string>()
  db.setAuthorizer((action, name) => {
    if (action === constants.SQLITE_READ && name) names.add(name)
    return constants.SQLITE_OK
  })
  try {
    db.prepare(statement(query, true))
  } finally {
    db.setAuthorizer(null)
  }
  for (const row of db.prepare("SELECT name FROM main.sqlite_schema WHERE type='view'").all()) names.delete(String(row.name))
  return [...names]
}

/** Use a new database, a path on disk, or an open connection owned by the app. */
export function sqlite(
  source: string | DatabaseSync = ':memory:',
): Database<DatabaseSync> & AsyncDisposable & { close(): Promise<void>; notify(): void; export(): Promise<Uint8Array<ArrayBuffer>> } {
  return typeof source === 'string' ? adapter(new DatabaseSync(source), true) : adapter(source, false)
}

export async function snapshot(backup: Uint8Array | Blob) {
  const bytes = await backupBytes(backup)
  const db = new DatabaseSync(':memory:')
  try {
    db.deserialize(bytes)
    if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') throw new Error('Invalid SQLite backup')
    return adapter(db, true)
  } catch (error) {
    db.close()
    throw error
  }
}

function adapter(db: DatabaseSync, owned: boolean): ReturnType<typeof sqlite> {
  db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON')
  const listeners = new Set<() => void>()
  // Distinguish reentry through await from a concurrent task that should
  // simply wait for this write. Descendants may still run after commit.
  const callback = new AsyncLocalStorage<{ active: boolean }>()
  const inTransactionCallback = () => callback.getStore()?.active === true
  let last: Promise<unknown> = Promise.resolve()
  const changes = db.prepare('SELECT total_changes() AS n')
  const data = db.prepare('PRAGMA data_version')
  const schema = db.prepare('PRAGMA schema_version')
  let previous: unknown
  let version: unknown
  let timer: ReturnType<typeof setInterval> | undefined
  const notify = () => {
    for (const listener of listeners) listener()
  }
  // Reading data_version itself needs a shared lock on a rollback-journal
  // database. Retry after a competing writer instead of throwing from a timer.
  const revision = () => {
    try {
      // DDL on this connection changes neither total_changes nor data_version.
      return data.get()!.data_version + '/' + schema.get()!.schema_version
    } catch (error) {
      const code = Number((error as { errcode?: number })?.errcode) & 255
      if (code === 5 || code === 6) return undefined // SQLITE_BUSY, SQLITE_LOCKED
      throw error
    }
  }
  const poll = () => {
    if (db.isTransaction || !db.isOpen) return
    const n = changes.get()!.n
    const v = revision()
    if (v === undefined) return
    if (n === previous && v === version) return
    previous = n
    version = v
    notify()
  }
  let closing: Promise<void> | undefined
  let closed = false
  const committed = (listener: () => void) => {
    if (closing) throw new Error('Database closed')
    if (!timer) {
      previous = changes.get()!.n
      version = revision()
      // Observe writes by a second connection or the app's own SQL, even
      // if it never calls notify(). Keep idle databases free of timers.
      timer = setInterval(poll, 500)
      timer.unref()
    }
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      if (!listeners.size) {
        clearInterval(timer)
        timer = undefined
      }
    }
  }
  function transaction<T>(begin: string, body: (sql: Run, db: DatabaseSync) => Promise<T>): Promise<T> {
    if (inTransactionCallback()) return Promise.reject(reentry())
    if (closed) return Promise.reject(new Error('Database closed'))
    const run = last.then(async () => {
      db.exec(begin)
      const before = changes.get()!.n
      let result
      const state = { active: true }
      try {
        const sql: Run = async (query, params = []) => {
          if (!state.active) throw new Error('The transaction ended')
          // An ON CONFLICT ROLLBACK constraint can end the transaction
          // even if the app catches the constraint error and keeps writing.
          if (!db.isTransaction) throw new Error('SQLite rolled back the transaction')
          const s = db.prepare(query)
          if (s.sourceSQL.trim() !== query.trim()) throw new Error('Expected one SQLite statement')
          const args = params as SQLInputValue[]
          if (s.columns().length) return s.all(...args)
          s.run(...args)
          return []
        }
        result = await callback.run(state, body, sql, db)
        db.exec('COMMIT')
      } catch (e) {
        if (db.isTransaction) db.exec('ROLLBACK')
        throw e
      } finally {
        state.active = false
      }
      const after = changes.get()!.n
      if (after !== before) {
        previous = after
        queueMicrotask(notify)
      }
      return result
    })
    last = run.catch(() => {})
    return run
  }
  async function drain() {
    listeners.clear()
    clearInterval(timer)
    timer = undefined
    // Allow internal reads queued by an earlier commit to finish on the
    // borrowed connection before the application closes it.
    await new Promise<void>((done) => setImmediate(done))
    closed = true
    await last
    callback.disable()
    if (owned) db.close()
  }
  const close = () => inTransactionCallback() ? Promise.reject(reentry()) : (closing ??= drain())
  return {
    inTransactionCallback,
    export: () => transaction('BEGIN DEFERRED', async (sql) => {
      // Pin a snapshot, including committed pages still in the WAL.
      await sql('SELECT count(*) FROM main.sqlite_schema')
      const bytes = db.serialize()
      // A detached SQLite image has no sidecars. sqlite3_deserialize
      // requires rollback format for an in-memory reader. The connection
      // and the source database keep their original journal mode.
      if (bytes[18] === 2 && bytes[19] === 2) bytes[18] = bytes[19] = 1
      return bytes
    }),
    readTables: owned ? async (_sql, query) => readTables(db, query) : undefined,
    transaction: (body) => transaction('BEGIN IMMEDIATE', body),
    readTransaction: (body) => transaction('BEGIN DEFERRED', body),
    committed,
    alone: (run) => run(),
    notify,
    close,
    [Symbol.asyncDispose]: close,
  }
}
