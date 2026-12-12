// What the types refuse. Each line below must fail to compile.

import { counter, mofu } from '../src/server.ts'
import * as schema from '../../../examples/workspace/server/schema.ts'

declare const ctx: DurableObjectState
const rest = { schema, forgetDeletesAfter: 'never', connect: () => null } as const

// A counter is a number that is never null.
// @ts-expect-error
mofu(ctx, { ...rest, tables: { tasks: { columns: { title: counter() } } } })
// A partition is a column of the table.
// @ts-expect-error
mofu(ctx, { ...rest, tables: { messages: { partitionBy: 'channel' } } })
// A row goes with a row of another synced table.
// @ts-expect-error
mofu(ctx, { ...rest, tables: { reactions: { goesWith: { table: 'lines', by: ['messageId'] } } } })
// A table is one of the schema's.
// @ts-expect-error
mofu(ctx, { ...rest, tables: { notes: {} } })
// A rule is given the column's own type.
// @ts-expect-error
mofu(ctx, { ...rest, tables: { tasks: { columns: { votes: { conflict: (held: string) => held } } } } })

// What the types do not refuse, and something else must:
// a counter with no default of 0, or on a real column;
mofu(ctx, { ...rest, tables: { tasks: { columns: { votes: counter() } } } })
// `by` columns that are not the parent's key, or are in another order;
mofu(ctx, { ...rest, tables: { reactions: { goesWith: { table: 'messages', by: ['emoji'] } } } })
// a row that goes with a table not named as synced;
mofu(ctx, { ...rest, tables: { reactions: { goesWith: { table: 'members', by: ['userId'] } } } })
// rows kept from someone on an update, where only an insert may say so.
mofu(ctx, { ...rest, tables: { tasks: { write: () => ({ keptFrom: ['someone'] }) } } })

// ---------------------------------------- Drizzle tables on a device

import type { Synced } from '../src/drizzle.ts'
import { yjs } from '../src/yjs.ts'
import { sqliteTable as table, text as txt, integer as int } from 'drizzle-orm/sqlite-core'

const web = {
  notes: table('notes', { id: txt().primaryKey(), workspace: txt().notNull(), pinned: int().notNull(), stars: int() }),
}
type Web = Synced<typeof web>

export const refusedOnTheDevice: Web[] = [
  // @ts-expect-error the column that names the sync actor holds text
  { notes: { actor: 'pinned' } },
  // @ts-expect-error a counter is never null
  { notes: { actor: 'workspace', counters: ['stars'] } },
  // @ts-expect-error a partition is a column of the table
  { notes: { actor: 'workspace', partitionBy: 'folder' } },
  // @ts-expect-error a Yjs document is bytes, not a number
  { notes: { actor: 'workspace', merged: { pinned: yjs() } } },
]
