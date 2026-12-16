import { DatabaseSync } from 'node:sqlite'
import type { Sql, Value } from '../src/index.ts'

/** Node's SQLite, as the core asks for one. */
export function nodeSql(db: DatabaseSync): Sql {
  const prepared = new Map<string, ReturnType<DatabaseSync['prepare']>>()
  let depth = 0
  return {
    run(query, ...params) {
      let s = prepared.get(query)
      if (!s) prepared.set(query, (s = db.prepare(query)))
      if (s.columns().length > 0) return s.all(...params) as Record<string, Value>[]
      s.run(...params)
      return []
    },
    transaction(body) {
      const name = `s${depth++}`
      db.exec(`savepoint ${name}`)
      try {
        const made = body()
        db.exec(`release ${name}`)
        return made
      } catch (e) {
        db.exec(`rollback to ${name}; release ${name}`)
        throw e
      } finally {
        depth--
      }
    },
  }
}

/** A copy of a database, as a restore puts one back. */
export function copyOf(db: DatabaseSync): DatabaseSync {
  const to = new DatabaseSync(':memory:')
  const made = db.prepare("select type, name, sql from sqlite_master where sql is not null order by type = 'index'").all() as { type: string; name: string; sql: string }[]
  for (const { type, name, sql } of made) {
    to.exec(sql)
    if (type !== 'table') continue
    for (const row of db.prepare(`select * from "${name}"`).all()) {
      const c = Object.keys(row)
      to.prepare(`insert into "${name}" (${c.map((x) => `"${x}"`).join(', ')}) values (${c.map(() => '?').join(', ')})`).run(...(Object.values(row) as Value[]))
    }
  }
  return to
}
