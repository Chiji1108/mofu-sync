// The client's database on SQLocal: SQLite in a worker, kept in the browser's own file system.

import type { Database, Tabs } from '@mofu-sync/client'
import type { SQLocal } from 'sqlocal'

/** The app's transaction, as SQLocal gives it: `tx.query(db.insert(…))` runs what Drizzle built, and `tx.sql` a statement. */
export type Transaction = Parameters<Parameters<SQLocal['transaction']>[0]>[0]

/**
 * The client is the app's own SQLocal, made with `reactive: true`: that is how a commit is heard of, in this tab or another.
 * Of the tabs that have one database open, one sends and receives; the others write, and see what arrives.
 */
export function sqlocal(client: SQLocal): Database<Transaction> {
  return {
    tabs: tabs(client),
    transaction: (body) => client.transaction((tx) => body((query, params = []) => tx.sql(query, ...params), tx)),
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

/**
 * For an app with no way of its own to run its migrations: the SQL files Drizzle Kit wrote, in the order of their names, run
 * once each. It is what `mofu()` takes as `migrate`, and nothing of Mofu's is in it: an app that runs its migrations another
 * way hands that over as it is.
 *
 * How many files this database has had is SQLite's own `user_version`, so the app is not to use that number for anything
 * else, and files are added at the end and not changed. Of two tabs, the second finds them run.
 */
export const migrations = (client: SQLocal, files: readonly string[]) => (): Promise<void> =>
  client.transaction(async (tx) => {
    const [held] = await tx.sql<{ user_version: number }>('PRAGMA user_version')
    for (let i = held!.user_version; i < files.length; i++) {
      for (const statement of files[i]!.split('--> statement-breakpoint')) if (statement.trim()) await tx.sql(statement)
      await tx.sql(`PRAGMA user_version = ${i + 1}`)
    }
  })

/** A name is held by a lock the browser gives back when the tab is gone, however it went; and tabs are told by a channel. */
function tabs(client: SQLocal): Tabs {
  const own = new Set<(what: any) => void>()
  const at = client.getDatabaseInfo().then(({ databasePath, storageType }) => `mofu:${storageType === 'memory' ? crypto.randomUUID() : databasePath}:`)
  const channel = at.then((name) => {
    const c = new BroadcastChannel(name)
    c.onmessage = (e) => { for (const l of [...own]) l(e.data) }
    return c
  })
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
      return new Set((await navigator.locks.query()).held!.flatMap((l) => (l.name!.startsWith(prefix) ? [l.name!.slice(prefix.length)] : [])))
    },
    say(what) {
      void last.then(async () => {
        // Closed: there is nobody here to say it.
        if (own.size === 0) return
        ;(await channel).postMessage(what)
        for (const l of [...own]) l(what)
      })
    },
    listen(listener) {
      own.add(listener)
      return () => {
        own.delete(listener)
        if (own.size > 0) return
        for (const release of mine) release()
        void channel.then((c) => c.close())
      }
    },
  }
}
