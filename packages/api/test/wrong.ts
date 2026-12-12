// What the types refuse. Each line below must fail to compile.

import { counter, define, merge, onConflict } from '@mofu-sync/drizzle'
import { days, mofu } from '../src/server.ts'
import { yjs } from '@mofu-sync/yjs'
import * as schema from '../../../examples/workspace/server/schema.ts'

const { members, messages, reactions, tasks } = schema
const actor = 'workspace'

// A counter is a number that is never null.
// @ts-expect-error
counter(tasks.title)
// A partition is a column of the table.
// @ts-expect-error
define({ actor, schema, tables: { messages: { partitionBy: tasks.id } } })
// A rule is for a column of the table.
// @ts-expect-error
define({ actor, schema, tables: { messages: { columns: [counter(tasks.votes)] } } })
// A row follows a row of another table.
// @ts-expect-error
define({ actor, schema, tables: { reactions: { follows: { table: reactions, by: [reactions.messageId] } } } })
// A table is one of the schema's.
// @ts-expect-error
define({ actor, schema, tables: { notes: {} } })
// A Yjs document is bytes, not text.
// @ts-expect-error
merge(tasks.title, yjs())

declare const ctx: DurableObjectState
const definition = define({ actor, schema, tables: { tasks: { columns: [onConflict(tasks.done, 'server'), counter(tasks.votes)] } } })
const rest = { definition, changeLogRetention: days(30), tombstoneRetention: 'never' } as const

// A column's function is given the column's own type.
// @ts-expect-error
mofu(ctx, { ...rest, policy: { connect: () => null, decide: { tasks: { done: (held: string) => held } } } })
// A check is of a table of the schema.
// @ts-expect-error
mofu(ctx, { ...rest, policy: { connect: () => null, write: { notes: () => {} } } })

// What the types do not refuse, and making the definition must:
// a counter with no default of 0, or on a real column;
define({ actor, schema, tables: { tasks: { columns: [counter(tasks.votes)] } } })
// two rules for one column;
define({ actor, schema, tables: { tasks: { columns: [counter(tasks.votes), onConflict(tasks.votes, 'reject')] } } })
// `by` columns that are not the parent's key, or are in another order;
define({ actor, schema, tables: { reactions: { follows: { table: messages, by: [reactions.emoji] } } } })
// a row that follows a table not named as synced;
define({ actor, schema, tables: { reactions: { follows: { table: members, by: [reactions.userId] } } } })
// a column whose rule is `server`, and no function for it;
mofu(ctx, { ...rest, policy: { connect: () => null } })
// rows that exclude someone on an update, where only the write that makes the row may say so;
mofu(ctx, { ...rest, policy: { connect: () => null, write: { tasks: () => ({ exclude: ['someone'] }) } } })
// on a device, a table that does not match the definition: another key, a
// column of another type, no column for the actor's name. The types of two
// schemas cannot be compared; the database is, when it is opened.
