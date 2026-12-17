import { define, synced } from '@mofu-sync/drizzle'
import { and, count, desc, eq, gt, gte, ne, sql } from 'drizzle-orm'
import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { arrival, copy, isVisibleTo, memberOf, mofu, routeSync, SyncActor } from '@mofu-sync/durable-objects'
import { derived } from '../src/index.ts'

// A workspace, with what is worked out of its rows said in each of the three ways, and a person, who has their list of
// channels out of every workspace: worked out in the workspace, and copied to the person's own actor.

const members = synced(sqliteTable('members', { userId: text('user_id').primaryKey() }))
const messages = synced(sqliteTable('messages', { id: text().primaryKey(), channel: text().notNull(), author: text().notNull(), body: text().notNull() }), (t) => ({ partitionBy: t.channel, paged: true }))
const reactions = synced(
  sqliteTable('reactions', { messageId: text('message_id').notNull(), userId: text('user_id').notNull(), emoji: text().notNull() }, (t) => [primaryKey({ columns: [t.messageId, t.userId, t.emoji] })]),
  (t) => ({ parent: { table: messages, by: t.messageId } }),
)
const reads = synced(sqliteTable('reads', { channel: text().notNull(), userId: text('user_id').notNull(), readTo: integer('read_to').notNull() }, (t) => [primaryKey({ columns: [t.channel, t.userId] })]))
const tasks = synced(sqliteTable('tasks', { id: text().primaryKey(), list: text().notNull(), done: integer({ mode: 'boolean' }).notNull().default(false) }))

// What is worked out.
const reactionCounts = synced(
  sqliteTable('reaction_counts', { messageId: text('message_id').notNull(), emoji: text().notNull(), count: integer().notNull() }, (t) => [primaryKey({ columns: [t.messageId, t.emoji] })]),
  (t) => ({ parent: { table: messages, by: t.messageId } }),
)
const progress = synced(sqliteTable('progress', { list: text().primaryKey(), done: integer().notNull(), total: integer().notNull() }))
const sizes = synced(sqliteTable('sizes', { channel: text().primaryKey(), messages: integer().notNull() }))
const talks = synced(sqliteTable('talks', { channel: text().notNull(), userId: text('user_id').notNull(), last: text().notNull(), unread: integer().notNull() }, (t) => [primaryKey({ columns: [t.channel, t.userId] })]))

const scores = synced(sqliteTable('scores', { userId: text('user_id').primaryKey(), game: text().notNull(), points: integer().notNull() }))
const latest = synced(sqliteTable('latest', { channel: text().primaryKey(), body: text().notNull(), author: text().notNull(), at: integer().notNull() }))
const top = synced(sqliteTable('top', { game: text().primaryKey(), leader: text().notNull(), points: integer().notNull(), players: integer().notNull(), strong: integer().notNull() }))
// Columns named as a query of the package's own might name what it asks for besides.
const high = synced(sqliteTable('high', { game: text().primaryKey(), n: integer().notNull(), rows: integer().notNull() }))
const laps = synced(sqliteTable('laps', { id: text().primaryKey(), track: text().notNull(), ms: integer().notNull() }))
const fastest = synced(sqliteTable('fastest', { track: text().primaryKey(), place: text().notNull(), n: integer().notNull() }))

// The person's, and what is between the two.
const myTalks = synced(sqliteTable('my_talks', { workspace: text().notNull(), channel: text().notNull(), last: text().notNull(), unread: integer().notNull() }, (t) => [primaryKey({ columns: [t.workspace, t.channel] })]))
const talking = copy('talking', { from: talks, to: myTalks, by: talks.userId, source: myTalks.workspace, columns: { channel: talks.channel, last: talks.last, unread: talks.unread } })

export const workspace = define('workspace', { members, messages, reactions, reads, tasks, scores, laps, reactionCounts, progress, sizes, talks, latest, top, high, fastest })
export const person = define('person', { myTalks })
type Env = { WORKSPACES: DurableObjectNamespace<WorkspaceActor>; PEOPLE: DurableObjectNamespace<PersonActor> }
const create = (ctx: DurableObjectState, tables: string[]) => async () => void tables.forEach((t) => ctx.storage.sql.exec(t.startsWith('create') ? t : `create table if not exists ${t}`))

/** Whether a message that is added is counted without asking for all of them: for a test. */
let quick = true
/** How many times `onChange` throws before it takes a change: for a test. */
let failing = 0
const kept = derived(workspace, (d) => [
  // How many of each reaction a message has. Rows of its message's: sent with it, and deleted with it.
  d.aggregate({ from: reactions, into: reactionCounts, by: { messageId: reactions.messageId, emoji: reactions.emoji }, values: { count: count() } }),
  // How much of each list of tasks is done.
  d.aggregate({ from: tasks, into: progress, by: { list: tasks.list }, values: { total: count(), done: sql<number>`coalesce(sum(${tasks.done}), 0)` } }),
  // How many messages a channel has, for everyone: so only those everyone is sent.
  d.aggregate({ from: messages, into: sizes, by: { channel: messages.channel }, values: { messages: count() } }),
  // The last message of a channel that everyone is sent: its text, who wrote it and when, all of one row.
  d.aggregate({ from: messages, into: latest, by: { channel: messages.channel }, first: { orderBy: [desc(arrival(messages))], columns: { body: messages.body, author: messages.author, at: arrival(messages) } } }),
  // Who has the most points of a game, and how many play it.
  d.aggregate({ from: scores, into: top, by: { game: scores.game }, values: { players: count(), strong: sql<number>`count(*) filter (where ${gte(scores.points, 100)})` }, first: { orderBy: [desc(scores.points)], columns: { leader: scores.userId, points: scores.points } } }),
  // How many have a hundred points or more: only those rows are counted, and a game nobody has that many in has no row.
  d.aggregate({ from: scores, into: high, by: { game: scores.game }, values: { n: count(), rows: count() }, where: gte(scores.points, 100) }),
  // The fastest lap of a track: the first row alone, and nothing counted.
  d.aggregate({ from: laps, into: fastest, by: { track: laps.track }, first: { orderBy: [laps.ms], columns: { place: laps.id, n: laps.ms } } }),
  // For each member and channel: the last message they may see, and how many came after the one they read to. Theirs alone.
  d.materialize({
    into: talks,
    touched: {
      messages: (row, db) => db.select({ userId: members.userId }).from(members).all().map(({ userId }) => ({ channel: row.channel, userId })),
      reads: (row) => [{ channel: row.channel, userId: row.userId }],
      members: (row, db) => db.selectDistinct({ channel: messages.channel }).from(messages).all().map(({ channel }) => ({ channel, userId: row.userId })),
    },
    row: ({ channel, userId }, db) => {
      if (!db.select().from(members).where(eq(members.userId, userId)).get()) return
      const seen = and(eq(messages.channel, channel), isVisibleTo(messages, userId))
      const last = db.select({ body: messages.body }).from(messages).where(seen).orderBy(desc(arrival(messages))).limit(1).get()
      if (!last) return
      const readTo = db.select().from(reads).where(and(eq(reads.channel, channel), eq(reads.userId, userId))).get()?.readTo ?? 0
      const unread = db.select({ n: count() }).from(messages).where(and(seen, gt(arrival(messages), readTo), ne(messages.author, userId))).get()!.n
      return { last: last.body, unread }
    },
    // A message that is added is the last there is, and one more that is unread: no other is read to know it.
    added: {
      messages: ({ userId }, held, row, db) => {
        if (!quick) return
        const sent = db.select({ id: messages.id }).from(messages).where(and(eq(messages.id, row.id), isVisibleTo(messages, userId))).get()
        return sent ? { last: row.body, unread: held.unread + (row.author === userId ? 0 : 1) } : {}
      },
    },
    visibility: ({ userId }) => ({ visibleTo: [userId] }),
    all: (db) => db.select({ channel: messages.channel, userId: members.userId }).from(messages).innerJoin(members, sql`1`).groupBy(messages.channel, members.userId).all(),
  }),
])

export class WorkspaceActor extends SyncActor<Env> {
  private cursors: SqlStorageCursor<any>[] = []
  private counted = { read: 0, written: 0 }
  /** What the queries so far read and wrote. A cursor says it once it was read to its end. */
  private count() {
    for (const c of this.cursors) (this.counted.read += c.rowsRead), (this.counted.written += c.rowsWritten)
    this.cursors = []
  }
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    const { sql: storage } = ctx.storage
    const exec = storage.exec.bind(storage)
    storage.exec = ((query: string, ...params: any[]) => {
      const cursor = exec(query, ...params)
      if (this.cursors.length >= 1000) this.count()
      this.cursors.push(cursor)
      return cursor
    }) as typeof storage.exec
  }
  mofu = mofu(this.ctx, {
    definition: workspace,
    migrate: create(this.ctx, [
      'members (user_id text primary key not null)',
      'messages (id text primary key not null, channel text not null, author text not null, body text not null)',
      'reactions (message_id text not null, user_id text not null, emoji text not null, primary key (message_id, user_id, emoji))',
      'reads (channel text not null, user_id text not null, read_to integer not null, primary key (channel, user_id))',
      'tasks (id text primary key not null, list text not null, done integer not null default 0)',
      'create index if not exists tasks_list on tasks (list)',
      'reaction_counts (message_id text not null, emoji text not null, count integer not null, primary key (message_id, emoji))',
      'progress (list text primary key not null, done integer not null, total integer not null)',
      'sizes (channel text primary key not null, messages integer not null)',
      'scores (user_id text primary key not null, game text not null, points integer not null)',
      'latest (channel text primary key not null, body text not null, author text not null, at integer not null)',
      'top (game text primary key not null, leader text not null, points integer not null, players integer not null, strong integer not null)',
      'high (game text primary key not null, n integer not null, rows integer not null)',
      'laps (id text primary key not null, track text not null, ms integer not null)',
      'fastest (track text primary key not null, place text not null, n integer not null)',
      'talks (channel text not null, user_id text not null, last text not null, unread integer not null, primary key (channel, user_id))',
    ]),
    connect: memberOf(members.userId),
    write: { members: 'server', messages: 'anyone', reactions: 'anyone', reads: 'anyone', tasks: 'anyone', scores: 'anyone', laps: 'anyone', reactionCounts: 'server', progress: 'server', sizes: 'server', talks: 'server', latest: 'server', top: 'server', high: 'server', fastest: 'server' },
    onChange: (changes, mofu) => {
      if (failing-- > 0) throw new Error('not now')
      kept.onChange(changes, mofu)
    },
    copies: [talking.with(this.env.PEOPLE)],
  })

  async run(what: string, a: any): Promise<unknown> {
    const { db } = this.mofu
    if (what === 'join') return this.mofu.insert(members, { userId: a.who })
    if (what === 'join many') return this.mofu.transaction(() => void Array.from({ length: a.rows }, (_, i) => this.mofu.insert(members, { userId: `m${i}` })))
    if (what === 'leave') return this.mofu.delete(members, { userId: a.who })
    if (what === 'say') return this.mofu.insert(messages, { id: a.id, channel: a.channel, author: a.who, body: a.body }, a.hiddenFrom && { hiddenFrom: a.hiddenFrom })
    if (what === 'say many') return this.mofu.transaction(() => void Array.from({ length: a.rows }, (_, i) => this.mofu.insert(messages, { id: `${a.id}${i}`, channel: a.channel ?? `${a.id}${i}`, author: a.who, body: `line ${i}` })))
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
    if (what === 'task many') return this.mofu.transaction(() => void Array.from({ length: a.rows }, (_, i) => this.mofu.insert(tasks, { id: `t${a.from + i}`, list: `list ${a.from + i}` })))
    if (what === 'finish') return this.mofu.update(tasks, { id: a.id }, { done: true })
    if (what === 'move') return this.mofu.update(tasks, { id: a.id }, { list: a.list })
    if (what === 'drop') return this.mofu.delete(tasks, { id: a.id })
    if (what === 'score') return db.select().from(scores).where(eq(scores.userId, a.who)).get() ? this.mofu.update(scores, { userId: a.who }, { points: a.points, ...(a.game && { game: a.game }) }) : this.mofu.insert(scores, { userId: a.who, game: a.game, points: a.points })
    if (what === 'unscore') return this.mofu.delete(scores, { userId: a.who })
    if (what === 'hide') return this.mofu.transaction(() => {
      const was = db.select().from(messages).where(eq(messages.id, a.id)).get()!
      this.mofu.delete(messages, { id: a.id })
      this.mofu.insert(messages, was, { hiddenFrom: a.from })
    })
    if (what === 'latest') return db.select().from(latest).orderBy(latest.channel).all()
    if (what === 'top') return db.select().from(top).orderBy(top.game).all()
    if (what === 'high') return db.select().from(high).orderBy(high.game).all()
    if (what === 'counts') return db.select().from(reactionCounts).orderBy(reactionCounts.messageId, reactionCounts.emoji).all()
    if (what === 'talks') return db.select().from(talks).orderBy(talks.channel, talks.userId).all()
    if (what === 'progress') return db.select().from(progress).orderBy(progress.list).all()
    if (what === 'sizes') return db.select().from(sizes).orderBy(sizes.channel).all()
    if (what === 'fail') return void (failing = a.times)
    if (what === 'quick') return void (quick = a.on)
    if (what === 'spoil') return void this.ctx.storage.sql.exec(`update progress set done = 99; delete from reaction_counts; delete from talks where user_id = 'bob'; insert into sizes (channel, messages, _mofu_arrival, _mofu_version, _mofu_metadata) select 'ghost', 5, 1, 1, '{"g":["x"]}'`)
    if (what === 'lap') return this.mofu.insert(laps, { id: a.id, track: a.track, ms: a.ms })
    if (what === 'unlap') return this.mofu.delete(laps, { id: a.id })
    if (what === 'lap many') return this.mofu.transaction(() => void Array.from({ length: a.rows }, (_, i) => this.mofu.insert(laps, { id: `l${String(i).padStart(5, '0')}`, track: a.track, ms: 1000 + ((i * 7919) % 5000) })))
    if (what === 'index laps') return void this.ctx.storage.sql.exec('create index laps_track_ms on laps (track, ms, id)')
    if (what === 'fastest') return db.select().from(fastest).orderBy(fastest.track).all()
    if (what === 'score many') return this.mofu.transaction(() => void Array.from({ length: a.rows }, (_, i) => this.mofu.insert(scores, { userId: `p${i}`, game: a.game, points: i % 1000 })))
    if (what === 'spoil first') return void this.ctx.storage.sql.exec(`delete from latest; update top set leader = 'nobody'; update fastest set place = 'nobody'; update high set n = 9`)
    if (what === 'empty') return void this.ctx.storage.sql.exec('delete from progress')
    if (what === 'unindex') return void this.ctx.storage.sql.exec('drop index tasks_list')
    if (what === 'check') return kept.check(this.mofu)
    if (what === 'rebuild') {
      const began = Date.now()
      const written = kept.rebuild(this.mofu)
      return { written, ms: Date.now() - began }
    }
    if (what === 'digest') return workspace.digest
    if (what === 'cost') {
      this.count()
      const cost = this.counted
      this.counted = { read: 0, written: 0 }
      return cost
    }
    throw new Error(`there is no ${what}`)
  }
}

export class PersonActor extends SyncActor<Env> {
  mofu = mofu(this.ctx, {
    definition: person,
    migrate: create(this.ctx, ['my_talks (workspace text not null, channel text not null, last text not null, unread integer not null, primary key (workspace, channel))']),
    connect: (identity) => (identity === this.ctx.id.name ? 'read' : null),
    write: { myTalks: 'server' },
    copies: [talking.with(this.env.WORKSPACES)],
  })
  async run(what: string): Promise<unknown> {
    if (what === 'talks') return this.mofu.db.select().from(myTalks).orderBy(myTalks.workspace, myTalks.channel).all()
    throw new Error(`there is no ${what}`)
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === '/up') return new Response('yes')
    const [, kind, name, what] = url.pathname.split('/').map(decodeURIComponent)
    if (kind === 'sync') return routeSync(request, { actors: { workspace: env.WORKSPACES, person: env.PEOPLE }, identity: url.searchParams.get('as') })
    try {
      const actor = (kind === 'workspace' ? env.WORKSPACES : env.PEOPLE).getByName(name!) as unknown as { run(what: string, a: unknown): Promise<unknown> }
      return Response.json((await actor.run(what!, await request.json())) ?? null)
    } catch (e) {
      return Response.json({ error: String(e) })
    }
  },
} satisfies ExportedHandler<Env>
