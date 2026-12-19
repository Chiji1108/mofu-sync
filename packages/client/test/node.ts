import { DatabaseSync } from 'node:sqlite'
import { digest, type Definition, type TableDefinition } from '@mofu-sync/definition'
import type { Transactions } from '../src/device.ts'

/** What the tests of a device alone give it: one kind of actor, with these tables. */
export const definitionOf = (tables: readonly TableDefinition[], contract?: string, actor = 'workspace'): Definition => {
  const manifest = { actor, tables }
  return { format: 1, digest: contract ?? digest(manifest), manifest }
}

const last = new WeakMap<DatabaseSync, Promise<unknown>>()
/** Node's SQLite as the app's. Transactions of one connection wait for one another, as they do in a browser. */
export function nodeDatabase(of: () => DatabaseSync, count?: { statements: number }): Transactions<DatabaseSync> {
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
          }, db)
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
