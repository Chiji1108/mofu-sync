import { DatabaseSync } from 'node:sqlite'
import type { Transactions } from '../src/index.ts'

/** Node's SQLite as the app's. Transactions wait for one another, as they do in a browser. */
export function nodeDatabase(of: () => DatabaseSync, count?: { statements: number }): Transactions {
  let last: Promise<unknown> = Promise.resolve()
  return {
    transaction(body) {
      const run = last.then(async () => {
        const db = of()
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
      last = run.catch(() => {})
      return run
    },
  }
}
