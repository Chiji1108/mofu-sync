import { DatabaseSync } from 'node:sqlite'

// D1's interface over Node's SQLite, as far as a projection uses it: statements that are bound, read, and run together as one
// transaction. It counts queries as D1 does for an invocation: a batch is one. It is the same SQLite and not D1: a test with Miniflare's D1 is beside it.

class Statement {
  private db: DatabaseSync
  private sql: string
  private values: unknown[]
  private asked: () => void
  constructor(db: DatabaseSync, sql: string, values: unknown[] = [], asked: () => void = () => {}) {
    this.asked = asked
    this.db = db
    this.sql = sql
    this.values = values
  }
  bind(...values: unknown[]) {
    return new Statement(this.db, this.sql, values, this.asked)
  }
  now() {
    const s = this.db.prepare(this.sql)
    const reads = /^\s*(select|pragma|with)/i.test(this.sql)
    const results = reads ? s.all(...(this.values as never[])) : (s.run(...(this.values as never[])), [])
    return { success: true, results, meta: {} }
  }
  async all() {
    this.asked()
    return this.now()
  }
  async run() {
    this.asked()
    return this.now()
  }
  async first() {
    this.asked()
    return this.now().results[0] ?? null
  }
}

export const d1 = (db = new DatabaseSync(':memory:')) => {
  let queries = 0
  const it = {
    prepare: (sql: string) => new Statement(db, sql, [], () => queries++),
    async batch(all: Statement[]) {
      queries++
      db.exec('begin')
      try {
        const out = all.map((s) => s.now())
        db.exec('commit')
        return out
      } catch (e) {
        db.exec('rollback')
        throw e
      }
    },
  }
  return { db, d1: it as unknown as D1Database, queries: () => queries }
}
