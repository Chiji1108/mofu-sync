// What the types refuse. Each line below must fail to compile.

import { attachment, counter, define, map, resolve, set, synced } from '@mofu-sync/drizzle'
import { yjs } from '@mofu-sync/yjs'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { mofu as device, type Database, type Mofu as Device } from '@mofu-sync/client'
import { usePartition } from '@mofu-sync/react'
import { add, memberOf, mofu, type Stream } from '@mofu-sync/durable-objects'
import * as example from '../../../examples/workspace/server/schema.ts'
import * as held from '../../../examples/workspace/web/src/schema.ts'
import { person as personOf, workspace as workspaceOf } from '../../../examples/workspace/web/src/sync.gen.ts'

// The example's tables, and one that is not synced: the actor's alone.
const schema = { ...example, tell: sqliteTable('tell', { person: text().primaryKey(), version: integer().notNull() }) }
const workspace = define('workspace', schema)

// ------------------------------------------------------ how a table is synced

const t = () => sqliteTable('t', { id: text().primaryKey(), n: integer().notNull(), maybe: integer(), done: integer({ mode: 'boolean' }).notNull(), words: text().notNull() })
synced(t(), (c) => ({ partitionBy: c.words, paged: true, columnStrategies: { n: counter() } }))

// @ts-expect-error a counter is a number
synced(t(), { columnStrategies: { words: counter() } })
// @ts-expect-error that is never null
synced(t(), { columnStrategies: { maybe: counter() } })
// @ts-expect-error the greater of two is of numbers
synced(t(), { columnStrategies: { words: resolve.max() } })
// @ts-expect-error a set is a list
synced(t(), { columnStrategies: { n: set() } })
// @ts-expect-error a map is an object
synced(t(), { columnStrategies: { n: map() } })
// @ts-expect-error a Yjs document is bytes, not text
synced(t(), { columnStrategies: { words: yjs() } })
// @ts-expect-error what an attachment column holds is a reference
synced(t(), { columnStrategies: { n: attachment() } })
// @ts-expect-error a column's function is given the column's own type
synced(t(), { columnStrategies: { done: resolve(({ current }: { current: string }) => current) } })
// @ts-expect-error a strategy is for a column of the table
synced(t(), { columnStrategies: { wrods: resolve.first() } })
// @ts-expect-error a partition is a column of the table
synced(t(), { partitionBy: schema.messages.channelId })
// @ts-expect-error a parent is synced
synced(t(), (c) => ({ parent: { table: schema.tell, by: c.words } }))
// @ts-expect-error there is no such word
synced(t(), { pagd: true })

// ------------------------------------------------------------------ the server

declare const ctx: DurableObjectState
declare const stream: Stream
const write = { members: 'server', channels: 'anyone', tasks: 'anyone', messages: 'anyone', reactions: 'anyone', files: 'anyone', blocks: 'anyone', reads: 'anyone', unreads: 'server' } as const
const rest = { definition: workspace, connect: memberOf(schema.members.userId), write } as const
const it = mofu(ctx, rest)

// What is not synced is written as any table is.
it.db.insert(schema.tell).values({ person: 'a', version: 1 }).run()
// @ts-expect-error a synced table is not: no device would hear of it
it.db.insert(schema.tasks)
// @ts-expect-error
it.db.update(schema.tasks)
// @ts-expect-error
it.db.delete(schema.members)
// @ts-expect-error and one that is not synced is not written with `mofu`
it.insert(schema.tell, { person: 'a', version: 1 })
// @ts-expect-error words are not added to
it.update(schema.tasks, { id: 'a' }, { title: add(1) })
// @ts-expect-error there is no such column
it.update(schema.tasks, { id: 'a' }, { titel: 'b' })
// @ts-expect-error a row the server makes is for everyone but some, or for some only, not both
it.insert(schema.tasks, { id: 'a', title: 'b' }, { hiddenFrom: ['a'], visibleTo: ['b'] })
// @ts-expect-error what is written after the first `await` would be outside the transaction
it.transaction(async () => {})

// @ts-expect-error a synced table nobody said anything of
mofu(ctx, { ...rest, write: { ...write, reads: undefined } })
// @ts-expect-error a check is of a synced table
mofu(ctx, { ...rest, write: { ...write, tell: 'anyone' } })
// @ts-expect-error a check is synchronous
mofu(ctx, { ...rest, write: { ...write, tasks: async () => {} } })
// @ts-expect-error
mofu(ctx, { ...rest, onChange: async () => {} })
// @ts-expect-error an identity is a string
memberOf(schema.tell.version)
// @ts-expect-error what is told downstream is of the synced tables, and their columns
mofu(ctx, { ...rest, downstream: { stream, tables: { tell: true } } })
// @ts-expect-error
mofu(ctx, { ...rest, downstream: { stream, tables: { tasks: { without: ['body'] } } } })

// ------------------------------------------------------------------ a device

declare const database: Database
const base = { database, identity: 'a', server: '', definitions: [workspaceOf, personOf] } as const
const channels = { id: text().primaryKey(), name: text().notNull() }
const of = text().notNull()
void device({ ...base, schema: { channels: sqliteTable('channels', { ...channels, workspace: of }) } })
// @ts-expect-error the column for the workspace is missing
void device({ ...base, schema: { channels: sqliteTable('channels', channels) } })
// @ts-expect-error a column the server does not have
void device({ ...base, schema: { channels: sqliteTable('channels', { ...channels, workspace: of, colour: integer() }) } })

declare const sync: Device<typeof held, [typeof workspaceOf, typeof personOf]>
const here = sync.actor(workspaceOf, '1')
here.partition(held.messages, 'development')
// @ts-expect-error which channel is not said
here.partition(held.messages)
// @ts-expect-error held whole
here.partition(held.tasks)
// @ts-expect-error the person's, not a workspace's
here.partition(held.myTasks)
void here.loadRows(held.messages, [{ id: 'm' }])
void here.loadRows(held.members, [{ userId: 'u' }])
// @ts-expect-error not its key
void here.loadRows(held.messages, [{ body: 'm' }])
// @ts-expect-error not synced
void here.loadRows(held.unsaved, [{ id: 'm' }])

const channel = usePartition(here, held.messages, 'development')
const pressed: (event: MouseEvent) => unknown = () => channel.loadOlder()
// @ts-expect-error an event is not what a page is asked for with
const passed: (event: MouseEvent) => unknown = channel.loadOlder
// @ts-expect-error after which rows is not said
void channel.loadNewer()
// @ts-expect-error a message's id does not say where it is
void channel.loadAround('m')

sync.onFailedChange((failed) => {
  // Which table it is of says what it holds.
  if (failed.table === 'messages' && failed.change === 'insert') failed.values.body satisfies string
  // @ts-expect-error a task has no body
  if (failed.table === 'tasks' && failed.change === 'insert') failed.values.body
})

// What the types do not refuse, and making the definition must: a strategy for a column of the key, `by` columns that are not the
// parent's key, a parent that is synced and not of this schema. And on a device, a column of another type or another key: the types of two
// libraries' columns cannot be compared, and the database is, when it is opened.
synced(t(), { columnStrategies: { id: resolve.first() } })
define('workspace', schema)
