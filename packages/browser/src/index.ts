import type { Database, Run } from '@mofu-sync/client'
import { tabs } from './tabs.ts'
import { directory, filename, type Job, type Reply } from './protocol.ts'

type Success = Extract<Reply, { ok: true }>
type Waiter = { resolve: (response: Success) => void; reject: (error: Error) => void }
type Changes = NonNullable<Success['changed']>
type Watch = { tables?: Set<string>; changed: () => void }

function connection() {
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'mofu-sqlite' })
  const pending: Waiter[] = []
  let failure: Error | undefined
  function terminate(error = new Error('Browser database closed')) {
    failure ??= error
    worker.terminate()
    for (const request of pending.splice(0)) request.reject(failure)
  }
  worker.onerror = event => terminate(new Error('Could not run the Mofu SQLite worker. ' + event.message))
  worker.onmessageerror = () => terminate(new Error('Could not read the SQLite worker reply'))
  // The worker processes messages in order, including a Promise.all inside
  // a transaction. A statement error fails that statement alone.
  worker.onmessage = ({ data }: MessageEvent<Reply>) => {
    const request = pending.shift()
    if (!request) return
    if (data.ok) request.resolve(data)
    else request.reject(Object.assign(new Error(data.message), { errcode: data.code }))
  }
  function send(job: Job) {
    return new Promise<Success>((resolve, reject) => {
      if (failure) return reject(failure)
      // Only transfer a private copy. importDatabase never detaches the
      // caller's own backup, including after a failed import.
      if (job.op === 'import') worker.postMessage(job, [job.bytes.buffer])
      else worker.postMessage(job)
      pending.push({ resolve, reject })
    })
  }
  return { send, terminate }
}

export type BrowserDatabase = Database & {
  /** Drain accepted transactions. Force aborts pending operations and
   * terminates the worker, for example when another tab signs out. */
  close(options?: { force?: boolean }): Promise<void>
  export(): Promise<Uint8Array<ArrayBuffer>>
}

function fileKey(file: string) {
  filename(file)
  if (!globalThis.isSecureContext || !navigator.locks || !navigator.storage?.getDirectory)
    throw new Error('Persistent SQLite needs HTTPS or localhost, OPFS and Web Locks. Use :memory: for a temporary database.')
  return 'mofu:' + JSON.stringify(file) + ':'
}

/** Persistent files never silently fall back to memory. */
export function browser(file: string): BrowserDatabase {
  const key = file === ':memory:' ? undefined : fileKey(file)
  const { send, terminate } = connection()
  const listeners = new Set<Watch>()
  const channel = key ? new BroadcastChannel(key + 'commits') : undefined
  const lifetime = Promise.withResolvers<void>()
  const ready = Promise.withResolvers<void>()
  const closed = new AbortController()
  const lock = key ? navigator.locks.request(key + 'open', { mode: 'shared' }, () => {
    ready.resolve()
    return lifetime.promise
  }).catch(ready.reject) : Promise.resolve()
  if (!key) ready.resolve()
  let closing: Promise<void> | undefined
  let last = Promise.resolve()
  const notify = (changed: Changes) => {
    for (const listener of listeners) {
      const { tables } = listener
      if (tables && changed !== '*' && !changed.some(name => tables.has(name))) continue
      // A listener throwing after COMMIT must not make the writer retry it.
      try { listener.changed() } catch (error) { globalThis.reportError(error) }
    }
  }
  if (channel) channel.onmessage = (message: MessageEvent<Changes>) => notify(message.data)
  const resume = () => {
    if (document.visibilityState === 'visible') notify('*')
  }
  document.addEventListener('visibilitychange', resume)
  window.addEventListener('pageshow', resume)

  function listen(watch: Watch) {
    if (closing) throw new Error('Browser database closed')
    listeners.add(watch)
    return () => { listeners.delete(watch) }
  }

  function exclusive<T>(body: () => Promise<T>): Promise<T> {
    if (closing) return Promise.reject(new Error('Browser database closed'))
    const result = last.then(async () => {
      await ready.promise
      const { signal } = closed
      signal.throwIfAborted()
      return key ? navigator.locks.request(key + 'transaction', { signal }, body) : body()
    })
    last = result.then(() => {}, () => {})
    return result
  }

  function transaction<T>(read: boolean, body: (sql: Run, tx: unknown) => Promise<T>) {
    return exclusive(async () => {
      const { signal } = closed
      const abort = Promise.withResolvers<never>()
      const cancel = () => abort.reject(signal.reason)
      await send({ op: 'begin', file, read })
      let active = true
      const run: Run = async (query, args = []) => {
        if (!active) throw new Error('The transaction ended')
        return (await send({ op: 'run', query, args })).rows
      }
      signal.addEventListener('abort', cancel, { once: true })
      try {
        const result = await Promise.race([body(run, undefined), abort.promise])
        active = false
        const { changed } = await send({ op: 'commit' })
        if (changed) {
          channel?.postMessage(changed)
          notify(changed)
        }
        return result
      } catch (error) {
        if (active && !signal.aborted) await send({ op: 'rollback' })
        throw error
      } finally {
        active = false
        signal.removeEventListener('abort', cancel)
      }
    })
  }

  return {
    tabs: key ? tabs(key) : undefined,
    transaction: body => transaction(false, body),
    readTransaction: body => transaction(true, body),
    readTables: async (_, query) => (await send({ op: 'reads', query })).rows.map(row => String(row.name)),
    observe: (names, changed) => listen({ tables: new Set(names), changed }),
    committed: changed => listen({ changed }),
    async alone(run) {
      if (!key) return run()
      const { signal } = closed
      try {
        await navigator.locks.request(key + 'sync', { signal }, run)
      } catch (error) {
        if (!signal.aborted) throw error
      }
    },
    export: () => exclusive(async () => {
      const bytes = (await send({ op: 'export', file })).rows[0]?.bytes
      if (!(bytes instanceof Uint8Array)) throw new Error('SQLite did not return a backup')
      return bytes.buffer instanceof ArrayBuffer
        ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        : new Uint8Array(bytes)
    }),
    close(options) {
      if (options?.force) {
        closed.abort(new Error('Browser database closed'))
        terminate()
      }
      return closing ??= last.then(async () => {
        closed.abort()
        terminate()
        listeners.clear()
        channel?.close()
        document.removeEventListener('visibilitychange', resume)
        window.removeEventListener('pageshow', resume)
        lifetime.resolve()
        await lock
      })
    },
  }
}

/** Import a consistent, standalone SQLite backup. Never overwrite a store. */
export async function importDatabase(file: string, backup: Uint8Array | Blob) {
  const bytes = backup instanceof Uint8Array ? new Uint8Array(backup) : new Uint8Array(await backup.arrayBuffer())
  if (bytes.length < 512 || new TextDecoder().decode(bytes.subarray(0, 16)) !== 'SQLite format 3\0')
    throw new Error('Expected a complete SQLite backup')
  // Reject truncated or padded files before allocating an OPFS pool. The
  // header's page count is authoritative only when both counters agree.
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const pageSize = view.getUint16(16) === 1 ? 65536 : view.getUint16(16)
  const pages = view.getUint32(28)
  const current = view.getUint32(24) === view.getUint32(92)
  if (pageSize < 512 || (pageSize & (pageSize - 1)) || bytes.length % pageSize ||
      (current && pages && pages !== bytes.length / pageSize))
    throw new Error('Expected a complete SQLite backup with matching page size and length')
  if (file === ':memory:') throw new Error('Import into a named persistent file')
  const key = fileKey(file)
  await navigator.locks.request(key + 'open', { ifAvailable: true }, async lock => {
    if (!lock) throw new Error('Close every tab with this database before importing')
    await navigator.locks.request(key + 'transaction', async () => {
      const { send, terminate } = connection()
      try {
        await send({ op: 'import', file, bytes })
      } finally {
        terminate()
      }
    })
  })
}

/** Copy a closed plain OPFS file, leaving the original intact. A database
 * with a pending journal needs a consistent backup from its previous driver. */
export async function importOPFS(source: string, destination = source) {
  filename(source)
  const root = await navigator.storage.getDirectory()
  const read = async (name: string) => (await root.getFileHandle(name)).getFile()
  const backup = await read(source)
  for (const suffix of ['-wal', '-journal']) {
    try {
      if ((await read(source + suffix)).size) throw new Error('Close all writers and create a standalone SQLite backup first')
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error
    }
  }
  await importDatabase(destination, backup)
}

/** Fails while any tab is still using this file, unless asked to wait. */
export async function deleteDatabase(file: string, options?: { wait?: boolean; signal?: AbortSignal }) {
  if (file === ':memory:') throw new Error('Only persistent databases can be removed')
  const key = fileKey(file)
  const request = options?.wait ? { signal: options.signal } : { ifAvailable: true }
  await navigator.locks.request(key + 'open', request, async lock => {
    if (!lock) throw new Error('Close every tab with this database before deleting')
    await navigator.locks.request(key + 'transaction', { signal: options?.signal }, async () => {
      const root = await navigator.storage.getDirectory()
      try {
        await root.removeEntry(await directory(file), { recursive: true })
      } catch (error) {
        if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error
      }
    })
  })
}

/** Test for a Mofu database, not an empty storage pool left by a failed
 * import or by a plain OPFS file which needs adoption first. */
export async function databaseExists(file: string) {
  if (file === ':memory:') return false
  const key = fileKey(file)
  // A delete may be waiting on another tab's lifetime lock. Inspect the
  // file under the shorter transaction lock, shared with import and
  // deletion themselves, so we can report that it is still on disk.
  return navigator.locks.request(key + 'transaction', async () => {
    const root = await navigator.storage.getDirectory()
    try {
      await root.getDirectoryHandle(await directory(file))
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotFoundError') return false
      throw error
    }
    const { send, terminate } = connection()
    try {
      return (await send({ op: 'exists', file })).rows[0]?.exists === true
    } finally {
      terminate()
    }
  })
}
