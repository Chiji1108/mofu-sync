import type { Run } from '@mofu-sync/client'
import type { Session } from './index.ts'
import type { SQLValue } from './table.ts'

/** SQLite's diagnostic tree. Detail text depends on the SQLite build. */
export type PlanStep = { id: number; parent: number; detail: string }
export type QueryTrace = {
  sql: string
  parameterCount: number
  rowCount: number
  milliseconds: number
  plan: PlanStep[]
}
export type QueryProfile<T> = { value: T; statements: QueryTrace[] }

const steps = (rows: Record<string, unknown>[]): PlanStep[] =>
  rows.map(({ id, parent, detail }) => ({ id: Number(id), parent: Number(parent), detail: String(detail) }))

export function explain(db: Session, tables: string[], query: { sql: string; args: SQLValue[] }) {
  return db.query(tables, 'EXPLAIN QUERY PLAN ' + query.sql, query.args).then(steps)
}

/** Trace this request only. Don't register a global callback or capture
 * returned rows, actor ids or any of the other bound parameter values. */
export function trace(run: Run, statements: QueryTrace[]): Run {
  return async (sql, args = []) => {
    const start = performance.now()
    const rows = await run(sql, args)
    const milliseconds = performance.now() - start
    const head = sql.replace(/^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/, '')
    const plan = /^(?:SELECT|VALUES|WITH)\b/i.test(head)
      ? steps(await run('EXPLAIN QUERY PLAN ' + sql, args)) : []
    statements.push({ sql, parameterCount: args.length, milliseconds, rowCount: rows.length, plan })
    return rows
  }
}
