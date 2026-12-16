// The client's database on SQLocal: SQLite in a worker, kept in the browser's own file system.

import type { Database } from '@mofu-sync/client'
import type { SQLocal } from 'sqlocal'

/**
 * The client is the app's own SQLocal, made with `reactive: true`: that is how a commit is heard of, in this tab or another.
 * Of the tabs that have one database open, one sends and receives; the others write, and see what arrives.
 */
export function sqlocal(client: SQLocal): Database {
  return {
    transaction: (body) => client.transaction((tx) => body((query, params = []) => tx.sql(query, ...params))),
    // SQLocal watches the tables a query opens, and one counted by its index is not opened.
    committed: (listener) => client.reactiveQuery((sql) => sql`select (select max(seq) from mofu_outbox) as last, (select count(*) from mofu_partitions not indexed) as parts, (select count(*) from mofu_asked not indexed) as asked, (select max(id) from mofu_outcomes) as outcome`).subscribe(listener).unsubscribe,
    async alone(run) {
      const { databasePath, storageType } = await client.getDatabaseInfo()
      // Where the browser keeps no files, each tab has a database of its own, whatever it is called.
      if (storageType === 'memory') return run()
      await navigator.locks.request(`mofu:${databasePath}`, run)
    },
  }
}
