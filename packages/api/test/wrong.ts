// What the types refuse. Each line below must fail to compile.

import { column, counter, define, max, replace, resolve, set } from '@mofu-sync/drizzle'
import { days, k2, mofu, type Stream } from '../src/server.ts'
import { yjs } from '@mofu-sync/yjs'
import * as schema from '../../../examples/workspace/server/schema.ts'

const { members, messages, reactions, tasks } = schema
const actor = 'workspace'

// A counter is a number that is never null.
// @ts-expect-error
column(tasks.title, counter())
// A partition is a column of the table.
// @ts-expect-error
define({ actor, schema, tables: { messages: { partitionBy: tasks.id } } })
// A strategy is for a column of the table.
// @ts-expect-error
define({ actor, schema, tables: { messages: { columns: [column(tasks.votes, counter())] } } })
// A row follows a row of another table.
// @ts-expect-error
define({ actor, schema, tables: { reactions: { follows: { table: reactions, by: [reactions.messageId] } } } })
// A table is one of the schema's.
// @ts-expect-error
define({ actor, schema, tables: { notes: {} } })
// A Yjs document is bytes, not text.
// @ts-expect-error
column(tasks.title, yjs())
// The greater of two is of numbers that are never null, and a set is a list.
// @ts-expect-error
column(tasks.title, max())
// @ts-expect-error
column(tasks.votes, set())

declare const ctx: DurableObjectState
const definition = define({ actor, schema, tables: { tasks: { columns: [column(tasks.done, resolve(({ current, incoming }) => current || incoming)), column(tasks.votes, counter())] } } })
declare const stream: Stream
const rest = { definition, tombstoneRetention: days(30) } as const

// A column's function is given the column's own type.
// @ts-expect-error
column(tasks.done, resolve(({ current }: { current: string }) => current))
// A check is of a table of the schema.
// @ts-expect-error
mofu(ctx, { ...rest, policy: { connect: () => null, write: { notes: () => {} } } })
// A row the server makes is for everyone but some, or for some only, not both.
// @ts-expect-error
mofu(ctx, { ...rest, policy: { connect: () => null } }).insert(tasks, { id: 'a', title: 'b' }, { exclude: ['a'], include: ['b'] })
// What is told downstream is of the schema's tables, and their columns.
// @ts-expect-error
mofu(ctx, { ...rest, policy: { connect: () => null }, downstream: { to: k2(stream), tables: { notes: true } } })
// @ts-expect-error
mofu(ctx, { ...rest, policy: { connect: () => null }, downstream: { to: k2(stream), tables: { tasks: { without: ['body'] } } } })
// What is written after the first `await` would be outside the transaction.
// @ts-expect-error
mofu(ctx, { ...rest, policy: { connect: () => null } }).transaction(async () => {})
// @ts-expect-error
mofu(ctx, { ...rest, policy: { connect: () => null }, changed: async () => {} })
// @ts-expect-error
mofu(ctx, { ...rest, policy: { connect: () => null, write: { tasks: async () => {} } } })

// What the types do not refuse, and making the definition must:
// a counter with no default of 0, or on a real column;
define({ actor, schema, tables: { tasks: { columns: [column(tasks.votes, counter())] } } })
// two strategies for one column;
define({ actor, schema, tables: { tasks: { columns: [column(tasks.votes, counter()), column(tasks.votes, replace({ onConflict: 'reject' }))] } } })
// `by` columns that are not the parent's key, or are in another order;
define({ actor, schema, tables: { reactions: { follows: { table: messages, by: [reactions.emoji] } } } })
// a row that follows a table not named as synced;
define({ actor, schema, tables: { reactions: { follows: { table: members, by: [reactions.userId] } } } })
// rows that exclude someone on an update, where only the write that makes the row may say so;
mofu(ctx, { ...rest, policy: { connect: () => null, write: { tasks: () => ({ exclude: ['someone'] }) } } })
// on a device, a table that does not match the definition: another key, a
// column of another type, no column for the actor's name. The types of two
// schemas cannot be compared; the database is, when it is opened.
