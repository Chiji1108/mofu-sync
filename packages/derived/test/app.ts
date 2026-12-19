import { copy, define, synced } from '@mofu-sync/drizzle'
import { and, count, desc, eq, gt, gte, like, ne, sql } from 'drizzle-orm'
import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { arrival, isVisibleTo, isVisibleToEveryone, type Visibility, memberOf, mofu, routeSync, SyncActor } from '@mofu-sync/durable-objects'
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
const laps = synced(sqliteTable('laps', { id: text().primaryKey(), track: text().notNull(), ms: integer().notNull(), at: integer(), tags: text({ mode: 'json' }).$type<string[]>(), day: integer({ mode: 'timestamp' }) }))
// What a column makes of a value, a list and a date, and `at`: a name the table read has too, for another column.
const records = synced(sqliteTable('records', { track: text().primaryKey(), holder: text().notNull(), at: integer().notNull(), seen: integer(), tags: text({ mode: 'json' }).$type<string[]>(), day: integer({ mode: 'timestamp' }) }))
const fastest = synced(sqliteTable('fastest', { track: text().primaryKey(), place: text().notNull(), n: integer().notNull() }))

// The first few rows of a group, each a row of its own.
const recent = synced(sqliteTable('recent', { channel: text().notNull(), id: text().notNull(), body: text().notNull(), author: text().notNull(), at: integer().notNull() }, (t) => [primaryKey({ columns: [t.channel, t.id] })]))
const podium = synced(sqliteTable('podium', { track: text().notNull(), lap: text().notNull(), ms: integer().notNull() }, (t) => [primaryKey({ columns: [t.track, t.lap] })]))

// Rows of a message's, and the last two of them: with the message they have no more room than its other rows leave.
const notes = synced(sqliteTable('notes', { id: text().primaryKey(), messageId: text('message_id').notNull(), text: text().notNull() }), (t) => ({ parent: { table: messages, by: t.messageId } }))
const lastNotes = synced(sqliteTable('last_notes', { messageId: text('message_id').notNull(), id: text().notNull(), text: text().notNull() }, (t) => [primaryKey({ columns: [t.messageId, t.id] })]), (t) => ({ parent: { table: messages, by: t.messageId } }))
// The key of a reaction has the message in it, which they are grouped by: the key kept is that key, each column once.
const lastReactions = synced(
  sqliteTable('last_reactions', { messageId: text('message_id').notNull(), userId: text('user_id').notNull(), emoji: text().notNull() }, (t) => [primaryKey({ columns: [t.messageId, t.userId, t.emoji] })]),
  (t) => ({ parent: { table: messages, by: t.messageId } }),
)

// What a message has besides, that nothing is worked out of: it only takes room.
const papers = synced(sqliteTable('papers', { id: text().primaryKey(), messageId: text('message_id').notNull(), text: text().notNull() }), (t) => ({ parent: { table: messages, by: t.messageId } }))
// All the notes of a message as one text: a row of the message's that grows with them.
const digests = synced(sqliteTable('digests', { messageId: text('message_id').primaryKey(), text: text().notNull() }), (t) => ({ parent: { table: messages, by: t.messageId } }))
// All that was said loudly in a channel as one text: a row with no parent, that may come to be too large for a row.
const shouts = synced(sqliteTable('shouts', { channel: text().primaryKey(), text: text().notNull() }))

// What is worked out of what is worked out: whether a message has the text of its notes.
const digestMarks = synced(sqliteTable('digest_marks', { messageId: text('message_id').primaryKey(), digests: integer().notNull() }), (t) => ({ parent: { table: messages, by: t.messageId } }))
// A row of the app's own that has a row that is worked out as its parent: refused.
const stuck = synced(sqliteTable('stuck', { id: text().primaryKey(), list: text().notNull() }), (t) => ({ parent: { table: progress, by: t.list } }))
// An actor whose `write` lets a device write what is worked out: it does not start.
const items = synced(sqliteTable('items', { id: text().primaryKey(), kind: text().notNull() }))
const itemCounts = synced(sqliteTable('item_counts', { kind: text().primaryKey(), count: integer().notNull() }))

// The person's, and what is between the two.
const myTalks = synced(sqliteTable('my_talks', { workspace: text().notNull(), channel: text().notNull(), last: text().notNull(), unread: integer().notNull() }, (t) => [primaryKey({ columns: [t.workspace, t.channel] })]))
const talking = copy('talking', { from: talks, into: myTalks, actor: talks.userId, source: myTalks.workspace, columns: { channel: talks.channel, last: talks.last, unread: talks.unread } })
const wrong = define('wrong', { items, itemCounts, myTalks })
const counted = derived(wrong, (d) => [d.aggregate({ from: items, into: itemCounts, groupBy: { kind: items.kind }, values: { count: count() } })])

export const workspace = define('workspace', { members, messages, reactions, reads, tasks, scores, laps, reactionCounts, progress, sizes, talks, latest, top, high, fastest, records, recent, podium, notes, lastNotes, lastReactions, papers, digests, shouts, digestMarks })
export const person = define('person', { myTalks })
type Env = { WORKSPACES: DurableObjectNamespace<WorkspaceActor>; PEOPLE: DurableObjectNamespace<PersonActor>; WRONG: DurableObjectNamespace<WrongActor> }
const create = (ctx: DurableObjectState, tables: string[]) => async () => void tables.forEach((t) => ctx.storage.sql.exec(t.startsWith('create') ? t : `create table if not exists ${t}`))

/** Whether a message that is added is counted without asking for all of them: for a test. */
let quick = true
let broken = false
/** Whether each member's list of channels is said to be for everyone: a rule that was changed, for a test. */
let wide = false
/** How many times `onChange` throws before it takes a change: for a test. */
let failing = 0
/** The rows that were worked out and not written: for a test. */
let passedOver: string[] = []
const kept = derived(workspace, (d) => [
  // How many of each reaction a message has. Rows of its message's: sent with it, and deleted with it.
  d.aggregate({ from: reactions, into: reactionCounts, groupBy: { messageId: reactions.messageId, emoji: reactions.emoji }, values: { count: count() } }),
  // How much of each list of tasks is done.
  d.aggregate({ from: tasks, into: progress, groupBy: { list: tasks.list }, values: { total: count(), done: sql<number>`coalesce(sum(${tasks.done}), 0)` } }),
  // How many messages a channel has, for everyone: so only those everyone is sent.
  d.aggregate({ from: messages, into: sizes, groupBy: { channel: messages.channel }, values: { messages: count() } }),
  // The last message of a channel that everyone is sent: its text, who wrote it and when, all of one row.
  d.aggregate({ from: messages, into: latest, groupBy: { channel: messages.channel }, first: { orderBy: [desc(arrival(messages))], columns: { body: messages.body, author: messages.author, at: arrival(messages) } } }),
  // Who has the most points of a game, and how many play it.
  d.aggregate({ from: scores, into: top, groupBy: { game: scores.game }, values: { players: count(), strong: sql<number>`count(*) filter (where ${gte(scores.points, 100)})` }, first: { orderBy: [desc(scores.points)], columns: { leader: scores.userId, points: scores.points } } }),
  // How many have a hundred points or more: only those rows are counted, and a game nobody has that many in has no row.
  d.aggregate({ from: scores, into: high, groupBy: { game: scores.game }, values: { n: count(), rows: count() }, where: gte(scores.points, 100) }),
  // The fastest lap of a track: the first row alone, and nothing counted.
  d.aggregate({ from: laps, into: fastest, groupBy: { track: laps.track }, first: { orderBy: [laps.ms], columns: { place: laps.id, n: laps.ms } } }),
  // The same with no `values` at all, an expression under the name of a column of the table read, and columns that are not plain values.
  d.aggregate({ from: laps, into: records, groupBy: { track: laps.track }, values: {}, first: { orderBy: [laps.ms], columns: { holder: laps.id, at: sql<number>`${laps.ms} * 2`, seen: laps.at, tags: laps.tags, day: laps.day } } }),
  // The last three messages of a channel that everyone is sent, and the hundred fastest laps of a track.
  d.top({ from: messages, into: recent, groupBy: { channel: messages.channel }, orderBy: [desc(arrival(messages))], limit: 3, columns: { id: messages.id, body: messages.body, author: messages.author, at: arrival(messages) } }),
  d.top({ from: notes, into: lastNotes, groupBy: { messageId: notes.messageId }, orderBy: [desc(arrival(notes))], limit: 2, columns: { id: notes.id, text: notes.text } }),
  d.top({ from: reactions, into: lastReactions, groupBy: { messageId: reactions.messageId }, orderBy: [desc(arrival(reactions))], limit: 2, columns: { userId: reactions.userId, emoji: reactions.emoji } }),
  d.top({ from: laps, into: podium, groupBy: { track: laps.track }, orderBy: [laps.ms], limit: 100, columns: { lap: laps.id, ms: laps.ms } }),
  d.aggregate({ from: notes, into: digests, groupBy: { messageId: notes.messageId }, values: { text: sql<string>`group_concat(${notes.text}, '')` } }),
  d.aggregate({ from: digests, into: digestMarks, groupBy: { messageId: digests.messageId }, values: { digests: count() } }),
  d.materialize({
    into: shouts,
    touched: { messages: (row) => (row.body.startsWith('LOUD') ? [{ channel: row.channel }] : []) },
    row: ({ channel }, db) => {
      const said = db.select({ body: messages.body }).from(messages).where(and(eq(messages.channel, channel), like(messages.body, 'LOUD%'), isVisibleToEveryone(messages))).orderBy(messages.id).all()
      // A mistake in a rule, for a test: a number where the column holds text.
      if (broken) return { text: 5 as unknown as string }
      return said.length > 0 ? { text: said.map((m) => m.body).join('') } : undefined
    },
    visibility: 'everyone',
    all: (db) => db.selectDistinct({ channel: messages.channel }).from(messages).where(like(messages.body, 'LOUD%')).all(),
  }),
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
    visibility: ({ userId }): Visibility => (wide ? { hiddenFrom: [] } : { visibleTo: [userId] }),
    all: (db) => db.select({ channel: messages.channel, userId: members.userId }).from(messages).innerJoin(members, sql`1`).groupBy(messages.channel, members.userId).all(),
  }),
], { notWritten: (row) => void passedOver.push(`${row.table} ${JSON.stringify(row.key)}: ${row.reason}`) })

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
      'laps (id text primary key not null, track text not null, ms integer not null, at integer, tags text, day integer)',
      'recent (channel text not null, id text not null, body text not null, author text not null, at integer not null, primary key (channel, id))',
      'podium (track text not null, lap text not null, ms integer not null, primary key (track, lap))',
      'notes (id text primary key not null, message_id text not null, text text not null)',
      'last_notes (message_id text not null, id text not null, text text not null, primary key (message_id, id))',
      'last_reactions (message_id text not null, user_id text not null, emoji text not null, primary key (message_id, user_id, emoji))',
      'papers (id text primary key not null, message_id text not null, text text not null)',
      'digests (message_id text primary key not null, text text not null)',
      'shouts (channel text primary key not null, text text not null)',
      'digest_marks (message_id text primary key not null, digests integer not null)',
      'records (track text primary key not null, holder text not null, at integer not null, seen integer, tags text, day integer)',
      'fastest (track text primary key not null, place text not null, n integer not null)',
      'talks (channel text not null, user_id text not null, last text not null, unread integer not null, primary key (channel, user_id))',
    ]),
    connect: memberOf(members.userId),
    write: { members: 'server', messages: 'anyone', reactions: 'anyone', reads: 'anyone', tasks: 'anyone', scores: 'anyone', laps: 'anyone', reactionCounts: 'server', progress: 'server', sizes: 'server', talks: 'server', latest: 'server', top: 'server', high: 'server', fastest: 'server', records: 'server', recent: 'server', podium: 'server', notes: 'anyone', lastNotes: 'server', lastReactions: 'server', papers: 'anyone', digests: 'server', shouts: 'server', digestMarks: 'server' },
    writers: [kept],
    onChange: () => {
      if (failing-- > 0) throw new Error('not now')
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
    if (what === 'broken') return void (broken = a.on)
    if (what === 'digest marks') return db.select().from(digestMarks).all()
    if (what === 'quick') return void (quick = a.on)
    if (what === 'spoil') return void this.ctx.storage.sql.exec(`update progress set done = 99; delete from reaction_counts; delete from talks where user_id = 'bob'; insert into sizes (channel, messages, _mofu_arrival, _mofu_version, _mofu_metadata) select 'ghost', 5, 1, 1, '{"g":["x"]}'`)
    if (what === 'lap') return this.mofu.insert(laps, { id: a.id, track: a.track, ms: a.ms, at: a.at, tags: a.tags, day: a.day === undefined ? undefined : new Date(a.day) })
    if (what === 'note') return this.mofu.insert(notes, { id: a.id, messageId: a.message, text: 'x'.repeat(a.size ?? 1) })
    if (what === 'swap notes') return this.mofu.transaction(() => {
      this.mofu.delete(notes, { id: a.out })
      this.mofu.insert(notes, { id: a.id, messageId: a.message, text: 'x'.repeat(a.size) })
    })
    if (what === 'paper') return this.mofu.insert(papers, { id: a.id, messageId: a.message, text: 'x'.repeat(a.size) })
    if (what === 'unpaper') return this.mofu.delete(papers, { id: a.id })
    if (what === 'digests') return db.select({ messageId: digests.messageId, size: sql<number>`length(${digests.text})` }).from(digests).all()
    if (what === 'shouts') return db.select({ channel: shouts.channel, size: sql<number>`length(${shouts.text})` }).from(shouts).all()
    if (what === 'shout') return this.mofu.insert(messages, { id: a.id, channel: a.channel, author: a.who, body: 'LOUD' + 'x'.repeat(a.size) })
    if (what === 'passed over') return passedOver.splice(0)
    if (what === 'unnote') return this.mofu.delete(notes, { id: a.id })
    if (what === 'waiting') return this.ctx.storage.sql.exec('select count(*) as n from mofu_events').one().n
    if (what === 'last notes') return db.select({ id: lastNotes.id }).from(lastNotes).orderBy(lastNotes.id).all().map((n) => n.id)
    if (what === 'last reactions') return db.select().from(lastReactions).orderBy(lastReactions.userId).all()
    if (what === 'relimit') {
      // The same rule with another `limit`, as after the app's code changed.
      const other = derived(workspace, (d) => [d.top({ from: messages, into: recent, groupBy: { channel: messages.channel }, orderBy: [desc(arrival(messages))], limit: a.limit, columns: { id: messages.id, body: messages.body, author: messages.author, at: arrival(messages) } })])
      return a.rebuild ? other.rebuild(this.mofu) : other.check(this.mofu).map((d) => [d.key.id, d.now ? 'missing' : 'not among them'])
    }
    if (what === 'recent') return db.select({ channel: recent.channel, id: recent.id, body: recent.body }).from(recent).orderBy(recent.channel, desc(recent.at)).all()
    if (what === 'podium') return db.select().from(podium).orderBy(podium.ms, podium.lap).all()
    if (what === 'relap') return this.mofu.update(laps, { id: a.id }, { ms: a.ms })
    if (what === 'records') return db.select().from(records).all()
    if (what === 'written') return this.ctx.storage.sql.exec(`select _mofu_version as v from ${a.table}`).toArray().map((r) => r.v)
    if (what === 'wide') return void (wide = a.on)
    if (what === 'seen') return db.select({ userId: talks.userId }).from(talks).where(isVisibleTo(talks, a.who)).orderBy(talks.userId).all().map((t) => t.userId)
    if (what === 'refused') {
      const said = (rules: Parameters<typeof derived<typeof workspace.schema, any>>[1]) => {
        try {
          return derived(workspace, rules), 'taken'
        } catch (e) {
          return (e as Error).message
        }
      }
      return [
        said((d) => [d.aggregate({ from: laps, into: fastest, groupBy: { track: laps.at as never }, first: { orderBy: [laps.ms], columns: { place: laps.id, n: laps.ms } } })]),
        said((d) => [d.aggregate({ from: laps, into: fastest, groupBy: { track: laps.track }, values: { n: count() }, first: { orderBy: [laps.ms], columns: { place: laps.id, n: laps.ms } } })]),
        said((d) => [d.aggregate({ from: laps, into: fastest, groupBy: { track: laps.track, place: laps.id }, values: { n: count() } })]),
        said((d) => [d.aggregate({ from: reactions, into: progress, groupBy: { list: reactions.emoji }, values: { total: count(), done: count() } })]),
        (() => {
          try {
            return derived(define('orphans', { tasks, progress, stuck }), (d) => [d.aggregate({ from: tasks, into: progress, groupBy: { list: tasks.list }, values: { total: count(), done: count() } })]), 'taken'
          } catch (e) {
            return (e as Error).message
          }
        })(),
        said((d) => [d.aggregate({ from: tasks, into: progress, groupBy: { list: tasks.list }, values: { total: count(), done: count() } }), d.aggregate({ from: tasks, into: progress, groupBy: { list: tasks.list }, values: { total: count(), done: count() } })]),
      ]
    }
    if (what === 'unlap') return this.mofu.delete(laps, { id: a.id })
    if (what === 'lap many') return this.mofu.transaction(() => void Array.from({ length: a.rows }, (_, i) => this.mofu.insert(laps, { id: `l${String(i).padStart(5, '0')}`, track: a.track, ms: 1000 + ((i * 7919) % 5000) })))
    if (what === 'index laps') return void this.ctx.storage.sql.exec('create index laps_track_ms on laps (track, ms, id)')
    if (what === 'fastest') return db.select().from(fastest).orderBy(fastest.track).all()
    if (what === 'score many') return this.mofu.transaction(() => void Array.from({ length: a.rows }, (_, i) => this.mofu.insert(scores, { userId: `p${i}`, game: a.game, points: i % 1000 })))
    if (what === 'spoil first') return void this.ctx.storage.sql.exec(`delete from latest; update top set leader = 'nobody'; update fastest set place = 'nobody'; update high set n = 9; delete from records`)
    if (what === 'spoil recent') return void this.ctx.storage.sql.exec(`delete from recent where id = '1'; update recent set body = 'x' where id = '2'; insert into recent (channel, id, body, author, at, _mofu_arrival, _mofu_version, _mofu_metadata) select 'general', 'ghost', 'x', 'x', 1, 1, 1, '{"g":["x"]}'`)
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

/** How many times the second of two writers throws before it takes a change: for a test. */
let stumbling = 0
/** An actor that is given its writers as its name says: most of them wrongly, for a test. */
export class WrongActor extends SyncActor<Env> {
  private as = this.ctx.id.name!
  mofu = mofu(this.ctx, {
    definition: wrong,
    migrate: create(this.ctx, [
      'items (id text primary key not null, kind text not null)',
      'item_counts (kind text primary key not null, count integer not null)',
      'my_talks (workspace text not null, channel text not null, last text not null, unread integer not null, primary key (workspace, channel))',
    ]),
    connect: () => 'write',
    write: { items: 'anyone', itemCounts: this.as === 'anyone' ? 'anyone' : 'server', myTalks: 'server' },
    writers: [
      ...(this.as === 'copied' ? [{ tables: [myTalks], onChange() {} }] : [counted]),
      ...(this.as === 'twice' ? [{ tables: [itemCounts], onChange() {} }] : []),
      ...(this.as === 'asynchronous writer' ? [{ tables: [], onChange: (async () => {}) as unknown as () => undefined }] : []),
      ...(this.as === 'stumbling' ? [{ tables: [], onChange() { if (stumbling-- > 0) throw new Error('not now') } }] : []),
    ],
    ...(this.as === 'asynchronous' && { onChange: (async () => {}) as unknown as () => undefined }),
    ...(this.as === 'promise' && { onChange: () => Promise.resolve() as unknown as undefined }),
    ...(this.as === 'copied' && { copies: [talking.with(this.env.WORKSPACES)] }),
  })
  async run(what: string, a: any): Promise<unknown> {
    if (what === 'add') return this.mofu.insert(items, { id: a.id, kind: a.kind })
    if (what === 'stumble') return void (stumbling = a.times)
    if (what === 'counts') return this.mofu.db.select().from(itemCounts).all()
    if (what === 'items') return this.mofu.db.select().from(items).all().length
    if (what === 'waiting') return this.ctx.storage.sql.exec('select count(*) as n from mofu_events').one().n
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
      const actor = (kind === 'workspace' ? env.WORKSPACES : kind === 'wrong' ? env.WRONG : env.PEOPLE).getByName(name!) as unknown as { run(what: string, a: unknown): Promise<unknown> }
      return Response.json((await actor.run(what!, await request.json())) ?? null)
    } catch (e) {
      return Response.json({ error: String(e) })
    }
  },
} satisfies ExportedHandler<Env>
