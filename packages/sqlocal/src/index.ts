// The client's database on SQLocal: SQLite in a worker, kept in the browser's own file system.

import type { Database, Run, Tabs } from '@mofu-sync/client'
import type { SQLocal } from 'sqlocal'

/** The active SQLocal transaction. */
export type Transaction = Parameters<Parameters<SQLocal['transaction']>[0]>[0]

// An app table or trigger can use ON CONFLICT ROLLBACK. If SQLite ended
// the transaction itself, the next statement would otherwise autocommit,
// and SQLocal would try to release its lock with no transaction to end.
async function inTransaction<T>(tx: Transaction, body: (run: Run, connection: Transaction) => Promise<T>): Promise<T> {
  let rolledBack: Error | undefined
  let pending = Promise.resolve()
  const run: Run = (query, params = []) => {
    const result = pending.then(async () => {
      if (rolledBack) throw rolledBack
      try {
        return await tx.sql(query, ...params)
      } catch (error) {
        // SQLite cannot nest BEGIN. Success means the original transaction
        // is gone. Leave an empty one for SQLocal's rollback and stop here.
        const restarted = await tx.sql('BEGIN').then(
          () => true,
          () => false,
        )
        if (restarted) rolledBack = new Error('SQLite rolled back the transaction', { cause: error })
        throw error
      }
    })
    pending = result.then(
      () => {},
      () => {},
    )
    return result
  }
  let output: T
  try {
    output = await body(run, tx)
  } finally {
    await pending
  }
  if (rolledBack) throw rolledBack
  return output
}

/**
 * The client is the app's own SQLocal, made with `reactive: true`: that is how a commit is heard of, in this tab or another.
 * Close the store first. If you own this SQLocal client, call the adapter's
 * close() outside transactions to drain queued work and stop its worker.
 */
export function sqlocal(client: SQLocal): Database<Transaction> & { close(): Promise<void> } {
  const active = new Set<Promise<unknown>>()
  let closing: Promise<void> | undefined
  return {
    tabs: tabs(client),
    async transaction(body) {
      if (closing) throw new Error('SQLocal adapter closed')
      const task = client.transaction((tx) => inTransaction(tx, body))
      active.add(task)
      try {
        return await task
      } finally {
        active.delete(task)
      }
    },
    close() {
      // SQLocal can otherwise close its worker mid-transaction. Skip the
      // optional PRAGMA optimize, which can need a write lock during teardown.
      return (closing ??= Promise.allSettled(active).then(() => client.destroy(true)))
    },
    // tables_used comes from SQLocal's SQLite build. A covering index
    // can be the only object opened, even for a SELECT through a view.
    readTables: async (sql, query) => {
      const tables = await sql(
        `SELECT DISTINCT s.tbl_name AS name FROM tables_used(?) u
         JOIN main.sqlite_schema s ON s.name=u.name AND s.type=u.type
         WHERE u.type IN ('table','index') AND u.wr=0`,
        [query],
      )
      return tables.map((row) => String(row.name))
    },
    observe: (tables, changed) => {
      const watches = tables.map((name) =>
        client
          .reactiveQuery({
            sql: 'SELECT 1 FROM "' + name.replaceAll('"', '""') + '" NOT INDEXED LIMIT 1',
            params: [],
          })
          .subscribe(changed),
      )
      return () => watches.forEach((w) => w.unsubscribe())
    },
    // SQLocal watches the tables a query opens, and one counted by its index is not opened.
    committed: (listener) =>
      client
        .reactiveQuery(
          (sql) =>
            sql`select (select max(seq) from mofu_outbox) as last, (select count(*) from mofu_partitions not indexed) as parts, (select count(*) from mofu_asked not indexed) as asked, (select max(id) from mofu_outcomes) as outcome`,
        )
        .subscribe(listener).unsubscribe,
    async alone(run) {
      const { databasePath, storageType } = await client.getDatabaseInfo()
      // Where the browser keeps no files, each tab has a database of its own, whatever it is called.
      if (storageType === 'memory') return run()
      await navigator.locks.request(`mofu:${databasePath}`, run)
    },
  }
}

/** A name is held by a lock the browser gives back when the tab is gone, however it went; and tabs are told by a channel. */
function tabs(client: SQLocal): Tabs {
  const own = new Set<(what: any) => void>()
  const at = client
    .getDatabaseInfo()
    .then(({ databasePath, storageType }) => `mofu:${storageType === 'memory' ? crypto.randomUUID() : databasePath}:`)
  // A local-only store never listens. Reopening sync on the same adapter
  // needs a fresh channel after the last listener closed the previous one.
  let channel: Promise<BroadcastChannel> | undefined
  // Asked for and let go of in order: what is said of a hold is said when it is there.
  let last: Promise<unknown> = at
  const mine = new Set<() => void>()
  return {
    hold(name) {
      let release!: () => void
      const held = new Promise<void>((done) => (release = done))
      mine.add(release)
      const prefix = at
      last = last.then(async () => {
        const lock = `${await prefix}hold:${name}`
        await new Promise<void>((granted) => void navigator.locks.request(lock, { mode: 'shared' }, () => (granted(), held)))
      })
      return () => void (last = last.then(() => (release(), mine.delete(release), new Promise((r) => setTimeout(r)))))
    },
    async held() {
      await last
      const prefix = `${await at}hold:`
      return new Set(
        (await navigator.locks.query()).held!.flatMap((l) => (l.name!.startsWith(prefix) ? [l.name!.slice(prefix.length)] : [])),
      )
    },
    say(what) {
      const target = channel
      if (!target) return
      void last.then(async () => {
        const active = await target
        // Never forward a queued notification into a reopened store.
        if (target !== channel) return
        active.postMessage(what)
        for (const l of [...own]) l(what)
      })
    },
    listen(listener) {
      const target = (channel ??= at.then((name) => {
        const c = new BroadcastChannel(name)
        c.onmessage = (e) => {
          if (channel !== target) return
          for (const l of [...own]) l(e.data)
        }
        return c
      }))
      own.add(listener)
      return () => {
        if (channel !== target || !own.delete(listener) || own.size > 0) return
        for (const release of mine) release()
        mine.clear()
        void target.then((c) => c.close())
        channel = undefined
      }
    },
  }
}
