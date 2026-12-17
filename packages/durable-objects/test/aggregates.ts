import { define, synced } from '@mofu-sync/drizzle'
import { and, count, desc, eq, gt, ne, sql } from 'drizzle-orm'
import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { arrival, isVisibleTo, memberOf, mofu, routeSync, SyncActor } from '../src/index.ts'
import { materialize } from './materialize.ts'

// A workspace with four things worked out from its rows, each kept as rows a device is sent: how many of each reaction a message
// has, the last message of each channel, how many messages each member has not read, and how many tasks are done.

const members = synced(sqliteTable('members', { userId: text('user_id').primaryKey() }))
const messages = synced(sqliteTable('messages', { id: text().primaryKey(), channel: text().notNull(), author: text().notNull(), body: text().notNull() }), (t) => ({ partitionBy: t.channel, paged: true }))
const reactions = synced(
  sqliteTable('reactions', { messageId: text('message_id').notNull(), userId: text('user_id').notNull(), emoji: text().notNull() }, (t) => [primaryKey({ columns: [t.messageId, t.userId, t.emoji] })]),
  (t) => ({ parent: { table: messages, by: t.messageId } }),
)
const reads = synced(sqliteTable('reads', { channel: text().notNull(), userId: text('user_id').notNull(), readTo: integer('read_to').notNull() }, (t) => [primaryKey({ columns: [t.channel, t.userId] })]))
const tasks = synced(sqliteTable('tasks', { id: text().primaryKey(), list: text().notNull(), done: integer({ mode: 'boolean' }).notNull().default(false) }))

// What is worked out. Each follows what it is of, or is for one person, so that who is sent it needs no rule of its own.
const reactionCounts = synced(
  sqliteTable('reaction_counts', { messageId: text('message_id').notNull(), emoji: text().notNull(), count: integer().notNull() }, (t) => [primaryKey({ columns: [t.messageId, t.emoji] })]),
  (t) => ({ parent: { table: messages, by: t.messageId } }),
)
const talks = synced(sqliteTable('talks', { channel: text().notNull(), userId: text('user_id').notNull(), last: text(), unread: integer().notNull() }, (t) => [primaryKey({ columns: [t.channel, t.userId] })]))
const progress = synced(sqliteTable('progress', { list: text().primaryKey(), done: integer().notNull(), total: integer().notNull() }))

export const workspace = define('workspace', { members, messages, reactions, reads, tasks, reactionCounts, talks, progress })
type Env = { WORKSPACES: DurableObjectNamespace<WorkspaceActor> }

export class WorkspaceActor extends SyncActor<Env> {
  private cursors: SqlStorageCursor<any>[] = []
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    const { sql: storage } = ctx.storage
    const exec = storage.exec.bind(storage)
    storage.exec = ((query: string, ...params: any[]) => {
      const cursor = exec(query, ...params)
      this.cursors.push(cursor)
      return cursor
    }) as typeof storage.exec
  }
  mofu = mofu(this.ctx, {
    definition: workspace,
    migrate: async () => {
      for (const t of [
        'members (user_id text primary key not null)',
        'messages (id text primary key not null, channel text not null, author text not null, body text not null)',
        'reactions (message_id text not null, user_id text not null, emoji text not null, primary key (message_id, user_id, emoji))',
        'reads (channel text not null, user_id text not null, read_to integer not null, primary key (channel, user_id))',
        'tasks (id text primary key not null, list text not null, done integer not null default 0)',
        'reaction_counts (message_id text not null, emoji text not null, count integer not null, primary key (message_id, emoji))',
        'talks (channel text not null, user_id text not null, last text, unread integer not null, primary key (channel, user_id))',
        'progress (list text primary key not null, done integer not null, total integer not null)',
      ]) this.ctx.storage.sql.exec(`create table if not exists ${t}`)
      this.ctx.storage.sql.exec('create index if not exists tasks_list on tasks (list)')
    },
    connect: memberOf(members.userId),
    write: {
      members: 'server', tasks: 'anyone', reads: 'anyone', reactions: 'anyone',
      messages: 'anyone',
      reactionCounts: 'server', talks: 'server', progress: 'server',
    },
    onChange: (changes) => {
      for (const kept of this.kept) kept.onChange(changes)
    },
  })

  private kept = [
    // How many of each reaction a message has. A row of its message's, so it is sent with it and deleted with it.
    materialize(() => this.mofu, {
      into: reactionCounts,
      key: ['messageId', 'emoji'],
      touched: (c) => (c.table === 'reactions' ? [{ messageId: c.row.messageId, emoji: c.row.emoji }] : []),
      row: ({ messageId, emoji }, db) => {
        const n = db.select({ n: count() }).from(reactions).where(and(eq(reactions.messageId, messageId), eq(reactions.emoji, emoji))).get().n
        return n > 0 ? { count: n } : undefined
      },
      all: (db) => db.select({ messageId: reactions.messageId, emoji: reactions.emoji }).from(reactions).groupBy(reactions.messageId, reactions.emoji).all(),
    }),
    // For each member and channel: the last message they may see, and how many came after the one they read to. Theirs alone.
    materialize(() => this.mofu, {
      into: talks,
      key: ['channel', 'userId'],
      touched: (c, db) =>
        c.table === 'messages' ? db.select({ userId: members.userId }).from(members).all().map(({ userId }: { userId: string }) => ({ channel: c.row.channel, userId }))
        : c.table === 'reads' ? [{ channel: c.row.channel, userId: c.row.userId }]
        : c.table === 'members' ? db.select({ channel: messages.channel }).from(messages).groupBy(messages.channel).all().map(({ channel }: { channel: string }) => ({ channel, userId: c.row.userId }))
        : [],
      row: ({ channel, userId }, db) => {
        if (!db.select().from(members).where(eq(members.userId, userId)).get()) return
        const seen = and(eq(messages.channel, channel), isVisibleTo(messages, userId))
        const last = db.select({ body: messages.body }).from(messages).where(seen).orderBy(desc(arrival(messages))).limit(1).get()
        if (!last) return
        const readTo = db.select().from(reads).where(and(eq(reads.channel, channel), eq(reads.userId, userId))).get()?.readTo ?? 0
        const unread = db.select({ n: count() }).from(messages).where(and(seen, gt(arrival(messages), readTo), ne(messages.author, userId))).get().n
        return { last: last.body, unread }
      },
      visibility: ({ userId }) => ({ visibleTo: [userId] }),
      all: (db) => db.select({ channel: messages.channel, userId: members.userId }).from(messages).innerJoin(members, sql`1`).groupBy(messages.channel, members.userId).all(),
    }),
    // How much of each list of tasks is done.
    materialize(() => this.mofu, {
      into: progress,
      key: ['list'],
      touched: (c) => (c.table === 'tasks' ? [{ list: c.row.list }] : []),
      row: ({ list }, db) => {
        const { total, done } = db.select({ total: count(), done: sql<number>`coalesce(sum(${tasks.done}), 0)` }).from(tasks).where(eq(tasks.list, list)).get()
        return total > 0 ? { done, total } : undefined
      },
      all: (db) => db.select({ list: tasks.list }).from(tasks).groupBy(tasks.list).all(),
    }),
  ]

  async run(what: string, a: any): Promise<unknown> {
    const { db } = this.mofu
    if (what === 'join') return this.mofu.insert(members, { userId: a.who })
    if (what === 'leave') return this.mofu.delete(members, { userId: a.who })
    if (what === 'say') return this.mofu.insert(messages, { id: a.id, channel: a.channel, author: a.who, body: a.body }, a.hiddenFrom && { hiddenFrom: a.hiddenFrom })
    if (what === 'say many') return this.mofu.transaction(() => void Array.from({ length: a.rows }, (_, i) => this.mofu.insert(messages, { id: `${a.id}${i}`, channel: a.channel, author: a.who, body: `line ${i}` })))
    if (what === 'edit') return this.mofu.update(messages, { id: a.id }, { body: a.body })
    if (what === 'unsay') return this.mofu.delete(messages, { id: a.id })
    if (what === 'react') return this.mofu.insert(reactions, { messageId: a.id, userId: a.who, emoji: a.emoji })
    if (what === 'react many') return this.mofu.transaction(() => void Array.from({ length: a.rows }, (_, i) => this.mofu.insert(reactions, { messageId: a.id, userId: `u${a.from + i}`, emoji: a.emoji })))
    if (what === 'unreact') return this.mofu.delete(reactions, { messageId: a.id, userId: a.who, emoji: a.emoji })
    if (what === 'read all') return this.mofu.transaction(() => void db.select().from(members).all().forEach(({ userId }) => void this.run('read', { channel: a.channel, who: userId })))
    if (what === 'read') {
      const readTo = db.select({ at: sql<number>`max(${arrival(messages)})` }).from(messages).where(eq(messages.channel, a.channel)).get()!.at
      return db.select().from(reads).where(and(eq(reads.channel, a.channel), eq(reads.userId, a.who))).get() ? this.mofu.update(reads, { channel: a.channel, userId: a.who }, { readTo }) : this.mofu.insert(reads, { channel: a.channel, userId: a.who, readTo })
    }
    if (what === 'task') return this.mofu.insert(tasks, { id: a.id, list: a.list })
    if (what === 'finish') return this.mofu.update(tasks, { id: a.id }, { done: true })
    if (what === 'move') return this.mofu.update(tasks, { id: a.id }, { list: a.list })
    if (what === 'drop') return this.mofu.delete(tasks, { id: a.id })
    if (what === 'counts') return db.select().from(reactionCounts).orderBy(reactionCounts.messageId, reactionCounts.emoji).all()
    if (what === 'talks') return db.select().from(talks).orderBy(talks.channel, talks.userId).all()
    if (what === 'progress') return db.select().from(progress).orderBy(progress.list).all()
    if (what === 'spoil') return void this.ctx.storage.sql.exec(`update progress set done = 99; delete from reaction_counts; insert into talks (channel, user_id, last, unread, _mofu_arrival, _mofu_version, _mofu_metadata) select 'ghost', 'ann', 'x', 5, 1, 1, '{"g":["x"]}'`)
    if (what === 'rebuild') return void this.kept.forEach((k) => k.rebuild())
    if (what === 'digest') return workspace.digest
    if (what === 'cost') {
      const of = (n: 'rowsRead' | 'rowsWritten') => this.cursors.reduce((sum, c) => sum + c[n], 0)
      const cost = { read: of('rowsRead'), written: of('rowsWritten') }
      this.cursors = []
      return cost
    }
    throw new Error(`there is no ${what}`)
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === '/up') return new Response('yes')
    const [, kind, name, what] = url.pathname.split('/').map(decodeURIComponent)
    if (kind === 'sync') return routeSync(request, { actors: { workspace: env.WORKSPACES }, identity: url.searchParams.get('as') })
    try {
      return Response.json((await env.WORKSPACES.getByName(name!).run(what!, await request.json())) ?? null)
    } catch (e) {
      return Response.json({ error: String(e) })
    }
  },
} satisfies ExportedHandler<Env>
