import { DatabaseSync } from 'node:sqlite'
import type { Transactions } from '../src/index.ts'

const last = new WeakMap<DatabaseSync, Promise<unknown>>()
/** Node's SQLite as the app's. Transactions of one connection wait for one another, as they do in a browser. */
export function nodeDatabase(of: () => DatabaseSync, count?: { statements: number }): Transactions {
  return {
    transaction(body) {
      const db = of()
      const run = (last.get(db) ?? Promise.resolve()).then(async () => {
        db.exec('begin immediate')
        try {
          const made = await body(async (query, params = []) => {
            if (count) count.statements++
            const s = db.prepare(query)
            if (s.columns().length > 0) return s.all(...(params as any[])) as Record<string, unknown>[]
            s.run(...(params as any[]))
            return []
          })
          db.exec('commit')
          return made
        } catch (e) {
          db.exec('rollback')
          throw e
        }
      })
      last.set(db, run.catch(() => {}))
      return run
    },
  }
}
