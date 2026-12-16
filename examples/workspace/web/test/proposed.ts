// The server's proposed API over the one that is built, as far as `server/workspace.ts` asks for it: so what runs here is
// the example's own actor, with its checks and its queries. What is not built does nothing.

import { getTableColumns, getTableName, sql, type SQL } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/durable-sqlite'
import { getTableConfig, type SQLiteTable } from 'drizzle-orm/sqlite-core'
import { Rejected, SyncActor, type Access, type Values } from '../../../../packages/durable-objects/src/index.ts'
import { built } from './built.ts'

type Check = (write: { identity: string; before: Values | null; after: Values | null }, db: unknown) => void | Rejected | { exclude?: string[]; include?: string[] }
type Options = {
  definition: Parameters<typeof built>[0] & { schema: Record<string, SQLiteTable>; resolutions: object }
  tombstoneRetention: number
  pageSize: Record<string, number>
  policy: { connect(identity: string, db: unknown): Access; write: Record<string, Check> }
}

export const reject = (reason: string) => new Rejected(reason)
export const hours = (n: number) => n * 60 * 60 * 1000
export const days = (n: number) => hours(n) * 24
export const arrival = (table: SQLiteTable): SQL<number> => sql`${table}."_mofu_arrival"`
export const visibleTo = (table: SQLiteTable, identity: string): SQL<boolean> => {
  const said = sql`${table}."_mofu_visibility"`
  return sql`(${said} is null or iif(json_extract(${said}, '$.include') is not null,
    exists (select 1 from json_each(${said}, '$.include') where value = ${identity}),
    not exists (select 1 from json_each(${said}, '$.exclude') where value = ${identity})))`
}
// What the actor is given of other products.
export const d1 = () => undefined
export const r2 = () => undefined
export const k2 = () => undefined
export const attachments = () => undefined

export function mofu(ctx: DurableObjectState, options: Options) {
  const { definition, policy, pageSize, tombstoneRetention } = options
  for (const table of Object.values(definition.schema)) {
    const { name, columns, primaryKeys } = getTableConfig(table)
    const key = primaryKeys[0]?.columns ?? columns.filter((c) => c.primary)
    const each = columns.map((c) => `"${c.name}" ${c.getSQLType()}${c.notNull ? ' not null' : ''}${c.default === undefined ? '' : ` default ${Number(c.default)}`}`)
    ctx.storage.sql.exec(`create table if not exists "${name}" (${each.join(', ')}, primary key (${key.map((c) => `"${c.name}"`).join(', ')}))`)
  }
  const db = drizzle(ctx.storage, { schema: definition.schema })
  const { digest, manifest } = built(definition)
  const actor = new SyncActor(ctx, {
    manifest, pageSize, tombstoneRetention,
    takes: (contract) => contract === digest,
    resolutions: definition.resolutions as never,
    epoch: async () => 0,
    connect: (identity) => policy.connect(identity, db),
    // A check that corrects what was written is not built: only what it refuses, and whom it names, is taken.
    check: ({ table, ...write }) => policy.write[table]?.(write, db),
  })
  return {
    db,
    fetch: (request: Request) => actor.fetch(request),
    recheck: (identity: string) => actor.recheck(identity),
    webSocketMessage: (ws: WebSocket, message: ArrayBuffer | string) => actor.webSocketMessage(ws, message),
    webSocketClose: (ws: WebSocket) => actor.webSocketClose(ws),
    alarm: () => actor.alarm(),
    delete: (table: SQLiteTable, key: Values) => actor.delete(getTableName(table), Object.values(key)),
    transaction: (writes: () => void) => actor.transaction(writes),
    insert: (table: SQLiteTable, row: Values, visibility?: { exclude?: string[]; include?: string[] }) =>
      actor.insert(getTableName(table), Object.fromEntries(Object.keys(getTableColumns(table)).map((c) => [c, row[c] ?? null])), visibility),
  }
}
