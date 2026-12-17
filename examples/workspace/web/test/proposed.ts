// The server's proposed API over the one that is built, as far as `server/workspace.ts` asks for it: so what runs here is
// the example's own actor, with its migrations, its checks and its queries. What is not built does nothing.

import { DurableObject } from 'cloudflare:workers'
import { getTableColumns, getTableName, sql, type SQL } from 'drizzle-orm'
import { drizzle, type DrizzleSqliteDODatabase } from 'drizzle-orm/durable-sqlite'
import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core'
import { Rejected, SyncActor as Built, type Access, type Values } from '../../../../packages/durable-objects/src/index.ts'
import { built } from './built.ts'

type Visibility = { hiddenFrom?: string[]; visibleTo?: string[] }
type Check = (write: { identity: string; before: Values | null; after: Values | null }, db: unknown) => void | Rejected | Visibility
type Options = {
  definition: Parameters<typeof built>[0] & { schema: Record<string, SQLiteTable>; resolutions: object }
  migrate(db: DrizzleSqliteDODatabase<Record<string, SQLiteTable>>): Promise<void>
  connect: SQLiteColumn | ((identity: string) => 'read' | 'write' | null)
  write: Record<string, 'anyone' | 'server' | Check>
}

export const reject = (reason: string) => new Rejected(reason)
export const add = () => undefined
export const memberOf = (identity: SQLiteColumn) => identity
export const arrival = (table: SQLiteTable): SQL<number> => sql`${table}."_mofu_arrival"`
export const isVisibleTo = (table: SQLiteTable, identity: string): SQL<boolean> => {
  const said = sql`${table}."_mofu_visibility"`
  return sql`(${said} is null or iif(json_extract(${said}, '$.include') is not null,
    exists (select 1 from json_each(${said}, '$.include') where value = ${identity}),
    not exists (select 1 from json_each(${said}, '$.exclude') where value = ${identity})))`
}
/** The names the server that is built has for them. */
const visibility = ({ hiddenFrom, visibleTo }: Visibility) => ({ ...(hiddenFrom && { exclude: hiddenFrom }), ...(visibleTo && { include: visibleTo }) })

const handlers = new WeakMap<object, Built>()
export class SyncActor<Env> extends DurableObject<Env> {
  declare mofu: object
  private get handler() {
    return handlers.get(this.mofu)!
  }
  override fetch(request: Request) {
    return this.handler.fetch(request)
  }
  override webSocketMessage(ws: WebSocket, message: ArrayBuffer | string) {
    return this.handler.webSocketMessage(ws, message)
  }
  override webSocketClose(ws: WebSocket) {
    return this.handler.webSocketClose(ws)
  }
  override alarm() {
    return this.handler.alarm()
  }
}

export function mofu(ctx: DurableObjectState, { definition, migrate, connect, write }: Options) {
  const db = drizzle(ctx.storage, { schema: definition.schema })
  // Drizzle's own does all of it before it returns.
  void migrate(db)
  const { digest, manifest } = built(definition)
  const rules = new Map(Object.entries(write).map(([name, rule]) => [getTableName(definition.schema[name]!), rule]))
  const members = typeof connect === 'function' ? undefined : connect.table as SQLiteTable
  const actor = new Built(ctx, {
    manifest,
    tombstoneRetention: 90 * 24 * 60 * 60 * 1000,
    pageSize: Object.fromEntries(manifest.tables.filter((t) => t.paged).map((t) => [t.name, 50])),
    takes: (contract) => contract === digest,
    resolutions: definition.resolutions as never,
    connect: (identity): Access => {
      if (typeof connect === 'function') return ((access) => access && { access, membership: '' })(connect(identity))
      const member = db.select({ since: arrival(members!) }).from(members!).where(sql`${connect} = ${identity}`).get()
      return member ? { access: 'write', membership: String(member.since) } : null
    },
    // A check that corrects what was written is not built: only what it refuses, and whom it names, is taken.
    check: ({ table, ...about }) => {
      const rule = rules.get(table)
      if (rule === 'server') return reject('it is changed on the server')
      const said = typeof rule === 'function' ? rule(about, db) : undefined
      return said && !(said instanceof Rejected) ? visibility(said) : said
    },
  })
  const it = {
    db,
    delete: (table: SQLiteTable, key: Values) => actor.transaction(() => {
      actor.delete(getTableName(table), Object.values(key))
      if (table === members) actor.recheck(key.userId as string)
    }),
    transaction: (writes: () => void) => actor.transaction(writes),
    insert: (table: SQLiteTable, row: Values, whom: Visibility = {}) =>
      actor.insert(getTableName(table), Object.fromEntries(Object.keys(getTableColumns(table)).map((c) => [c, row[c] ?? null])), visibility(whom)),
  }
  handlers.set(it, actor)
  return it
}
