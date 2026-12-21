import {
  actor,
  arrival,
  copy,
  countRows as count,
  isVisibleTo,
  isVisibleToEveryone,
  type Visibility,
  memberOf,
  routeSync,
  sql,
  SyncActor,
} from '@mofu-sync/durable-objects'
import { serverTable } from '@mofu-sync/orm/table'
import { derived } from '../src/index.ts'
import {
  workspace,
  person,
  members,
  messages,
  reactions,
  reads,
  tasks,
  scores,
  laps,
  reactionCounts,
  progress,
  sizes,
  talks,
  latest,
  top,
  high,
  fastest,
  records,
  recent,
  podium,
  notes,
  lastNotes,
  lastReactions,
  papers,
  digests,
  shouts,
  digestMarks,
  items,
  itemCounts,
  myTalks,
} from './generated.ts'
const talking = copy('talking', {
  from: talks,
  into: myTalks,
  actor: 'userId',
  source: 'workspace',
  columns: { channel: 'channel', last: 'last', unread: 'unread' },
})
const wrong = person
const counted = derived(wrong, (d) => [
  d.aggregate({ from: items, into: itemCounts, groupBy: { kind: items.c.kind }, values: { count: count() } }),
])

type Env = {
  WORKSPACES: DurableObjectNamespace<WorkspaceActor>
  PEOPLE: DurableObjectNamespace<PersonActor>
  WRONG: DurableObjectNamespace<WrongActor>
}
/** Whether a message that is added is counted without asking for all of them: for a test. */
let quick = true
let broken = false
/** Whether each member's list of channels is said to be for everyone: a rule that was changed, for a test. */
let wide = false
/** How many times `onChange` throws before it takes a change: for a test. */
let failing = 0
/** The rows that were worked out and not written: for a test. */
let passedOver: string[] = []
const kept = derived(
  workspace,
  (d) => [
    // How many of each reaction a message has. Rows of its message's: sent with it, and deleted with it.
    d.aggregate({
      from: reactions,
      into: reactionCounts,
      groupBy: { messageId: reactions.c.messageId, emoji: reactions.c.emoji },
      values: { count: count() },
    }),
    // How much of each list of tasks is done.
    d.aggregate({
      from: tasks,
      into: progress,
      groupBy: { list: tasks.c.list },
      values: { total: count(), done: sql<number>`coalesce(sum(${tasks.c.done}), 0)` },
    }),
    // How many messages a channel has, for everyone: so only those everyone is sent.
    d.aggregate({ from: messages, into: sizes, groupBy: { channel: messages.c.channel }, values: { messages: count() } }),
    // The last message of a channel that everyone is sent: its text, who wrote it and when, all of one row.
    d.aggregate({
      from: messages,
      into: latest,
      groupBy: { channel: messages.c.channel },
      first: {
        orderBy: [arrival(messages).desc()],
        columns: { body: messages.c.body, author: messages.c.author, at: arrival(messages) },
      },
    }),
    // Who has the most points of a game, and how many play it.
    d.aggregate({
      from: scores,
      into: top,
      groupBy: { game: scores.c.game },
      values: { players: count(), strong: sql<number>`count(*) filter (where ${scores.c.points.gte(100)})` },
      first: { orderBy: [scores.c.points.desc()], columns: { leader: scores.c.userId, points: scores.c.points } },
    }),
    // How many have a hundred points or more: only those rows are counted, and a game nobody has that many in has no row.
    d.aggregate({
      from: scores,
      into: high,
      groupBy: { game: scores.c.game },
      values: { n: count(), rows: count() },
      where: scores.c.points.gte(100),
    }),
    // The fastest lap of a track: the first row alone, and nothing counted.
    d.aggregate({
      from: laps,
      into: fastest,
      groupBy: { track: laps.c.track },
      first: { orderBy: [laps.c.ms.asc()], columns: { place: laps.c.id, n: laps.c.ms } },
    }),
    // The same with no `values` at all, an expression under the name of a column of the table read, and columns that are not plain values.
    d.aggregate({
      from: laps,
      into: records,
      groupBy: { track: laps.c.track },
      values: {},
      first: {
        orderBy: [laps.c.ms.asc()],
        columns: { holder: laps.c.id, at: sql<number>`${laps.c.ms} * 2`, seen: laps.c.at, tags: laps.c.tags, day: laps.c.day },
      },
    }),
    // The last three messages of a channel that everyone is sent, and the hundred fastest laps of a track.
    d.top({
      from: messages,
      into: recent,
      groupBy: { channel: messages.c.channel },
      orderBy: [arrival(messages).desc()],
      limit: 3,
      columns: { id: messages.c.id, body: messages.c.body, author: messages.c.author, at: arrival(messages) },
    }),
    d.top({
      from: notes,
      into: lastNotes,
      groupBy: { messageId: notes.c.messageId },
      orderBy: [arrival(notes).desc()],
      limit: 2,
      columns: { id: notes.c.id, text: notes.c.text },
    }),
    d.top({
      from: reactions,
      into: lastReactions,
      groupBy: { messageId: reactions.c.messageId },
      orderBy: [arrival(reactions).desc()],
      limit: 2,
      columns: { userId: reactions.c.userId, emoji: reactions.c.emoji },
    }),
    d.top({
      from: laps,
      into: podium,
      groupBy: { track: laps.c.track },
      orderBy: [laps.c.ms.asc()],
      limit: 100,
      columns: { lap: laps.c.id, ms: laps.c.ms },
    }),
    d.aggregate({
      from: notes,
      into: digests,
      groupBy: { messageId: notes.c.messageId },
      values: { text: sql<string>`group_concat(${notes.c.text}, '')` },
    }),
    d.aggregate({ from: digests, into: digestMarks, groupBy: { messageId: digests.c.messageId }, values: { digests: count() } }),
    d.materialize({
      into: shouts,
      touched: { messages: (row) => (row.body.startsWith('LOUD') ? [{ channel: row.channel }] : []) },
      row: ({ channel }, db) => {
        const said = db
          .from(messages)
          .where(messages.c.channel.eq(channel).and(messages.c.body.like('LOUD%')).and(isVisibleToEveryone(messages)))
          .orderBy(messages.c.id.asc())
          .select({ body: messages.c.body })
          .all()
        // A mistake in a rule, for a test: a number where the column holds text.
        if (broken) return { text: 5 as unknown as string }
        return said.length > 0 ? { text: said.map((m) => m.body).join('') } : undefined
      },
      visibility: 'everyone',
      all: (db) =>
        db
          .from(messages)
          .where(messages.c.body.like('LOUD%'))
          .select({ channel: messages.c.channel })
          .groupBy(messages.c.channel)
          .all(),
    }),
    // For each member and channel: the last message they may see, and how many came after the one they read to. Theirs alone.
    d.materialize({
      into: talks,
      touched: {
        messages: (row, db) =>
          db
            .from(members)
            .select({ userId: members.c.userId })
            .all()
            .map(({ userId }) => ({ channel: row.channel, userId })),
        reads: (row) => [{ channel: row.channel, userId: row.userId }],
        members: (row, db) =>
          db
            .from(messages)
            .select({ channel: messages.c.channel })
            .groupBy(messages.c.channel)
            .all()
            .map(({ channel }) => ({ channel, userId: row.userId })),
      },
      row: ({ channel, userId }, db) => {
        if (!db.from(members).where(members.c.userId.eq(userId)).first()) return
        const seen = messages.c.channel.eq(channel).and(isVisibleTo(messages, userId))
        const last = db
          .from(messages)
          .where(seen)
          .orderBy(arrival(messages).desc())
          .limit(1)
          .select({ body: messages.c.body })
          .first()
        if (!last) return
        const readTo = db.from(reads).where({ channel: channel, userId: userId }).first()?.readTo ?? 0
        const unread = db
          .from(messages)
          .where(seen.and(arrival(messages).gt(readTo)).and(messages.c.author.ne(userId)))
          .select({ n: count() })
          .first()!.n
        return { last: last.body, unread }
      },
      // A message that is added is the last there is, and one more that is unread: no other is read to know it.
      added: {
        messages: ({ userId }, held, row, db) => {
          if (!quick) return
          const sent = db
            .from(messages)
            .where(messages.c.id.eq(row.id).and(isVisibleTo(messages, userId)))
            .select({ id: messages.c.id })
            .first()
          return sent ? { last: row.body, unread: held.unread + (row.author === userId ? 0 : 1) } : {}
        },
      },
      visibility: ({ userId }): Visibility => (wide ? { hiddenFrom: [] } : { visibleTo: [userId] }),
      all: (db) =>
        db
          .from(messages)
          .select({ channel: messages.c.channel })
          .groupBy(messages.c.channel)
          .all()
          .flatMap((c) =>
            db
              .from(members)
              .all()
              .map((m) => ({ ...m, ...c })),
          ),
    }),
  ],
  { notWritten: (row) => void passedOver.push(`${row.table} ${JSON.stringify(row.key)}: ${row.reason}`) },
)

export class WorkspaceActor extends SyncActor<Env> {
  private cursors: SqlStorageCursor<any>[] = []
  private counted = { read: 0, written: 0 }
  /** What the queries so far read and wrote. A cursor says it once it was read to its end. */
  private count() {
    for (const c of this.cursors) ((this.counted.read += c.rowsRead), (this.counted.written += c.rowsWritten))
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
  mofu = actor(this.ctx, workspace, {
    connect: memberOf(members.c.userId),
    writes: {
      members: 'server',
      messages: 'anyone',
      reactions: 'anyone',
      reads: 'anyone',
      tasks: 'anyone',
      scores: 'anyone',
      laps: 'anyone',
      reaction_counts: 'server',
      progress: 'server',
      sizes: 'server',
      talks: 'server',
      latest: 'server',
      top: 'server',
      high: 'server',
      fastest: 'server',
      records: 'server',
      recent: 'server',
      podium: 'server',
      notes: 'anyone',
      last_notes: 'server',
      last_reactions: 'server',
      papers: 'anyone',
      digests: 'server',
      shouts: 'server',
      digest_marks: 'server',
    },
    writers: [kept],
    onChange: () => {
      if (failing-- > 0) throw new Error('not now')
    },
    copies: [talking.with(this.env.PEOPLE)],
  })

  async run(what: string, a: any): Promise<unknown> {
    const { db } = this.mofu
    if (what === 'join') return this.mofu.insert(members, { userId: a.who })
    if (what === 'join many')
      return this.mofu.transaction(
        () => void Array.from({ length: a.rows }, (_, i) => this.mofu.insert(members, { userId: `m${i}` })),
      )
    if (what === 'leave') return this.mofu.delete(members, { userId: a.who })
    if (what === 'say')
      return this.mofu.insert(
        messages,
        { id: a.id, channel: a.channel, author: a.who, body: a.body },
        a.hiddenFrom && { hiddenFrom: a.hiddenFrom },
      )
    if (what === 'say many')
      return this.mofu.transaction(
        () =>
          void Array.from({ length: a.rows }, (_, i) =>
            this.mofu.insert(messages, {
              id: `${a.id}${i}`,
              channel: a.channel ?? `${a.id}${i}`,
              author: a.who,
              body: `line ${i}`,
            }),
          ),
      )
    if (what === 'edit') return this.mofu.update(messages, { id: a.id }, { body: a.body })
    if (what === 'unsay') return this.mofu.delete(messages, { id: a.id })
    if (what === 'react') return this.mofu.insert(reactions, { messageId: a.id, userId: a.who, emoji: a.emoji })
    if (what === 'react many')
      return this.mofu.transaction(
        () =>
          void Array.from({ length: a.rows }, (_, i) =>
            this.mofu.insert(reactions, { messageId: a.id, userId: `u${a.from + i}`, emoji: a.emoji }),
          ),
      )
    if (what === 'unreact') return this.mofu.delete(reactions, { messageId: a.id, userId: a.who, emoji: a.emoji })
    if (what === 'read all')
      return this.mofu.transaction(
        () =>
          void db
            .from(members)
            .all()
            .forEach(({ userId }) => void this.run('read', { channel: a.channel, who: userId })),
      )
    if (what === 'read') {
      const readTo = db
        .from(messages)
        .where(messages.c.channel.eq(a.channel))
        .select({ at: sql<number>`max(${arrival(messages)})` })
        .first()!.at
      return db.from(reads).where({ channel: a.channel, userId: a.who }).first()
        ? this.mofu.update(reads, { channel: a.channel, userId: a.who }, { readTo })
        : this.mofu.insert(reads, { channel: a.channel, userId: a.who, readTo })
    }
    if (what === 'task') return this.mofu.insert(tasks, { id: a.id, list: a.list })
    if (what === 'task many')
      return this.mofu.transaction(
        () =>
          void Array.from({ length: a.rows }, (_, i) =>
            this.mofu.insert(tasks, { id: `t${a.from + i}`, list: `list ${a.from + i}` }),
          ),
      )
    if (what === 'finish') return this.mofu.update(tasks, { id: a.id }, { done: true })
    if (what === 'move') return this.mofu.update(tasks, { id: a.id }, { list: a.list })
    if (what === 'drop') return this.mofu.delete(tasks, { id: a.id })
    if (what === 'score')
      return db.from(scores).where(scores.c.userId.eq(a.who)).first()
        ? this.mofu.update(scores, { userId: a.who }, { points: a.points, ...(a.game && { game: a.game }) })
        : this.mofu.insert(scores, { userId: a.who, game: a.game, points: a.points })
    if (what === 'unscore') return this.mofu.delete(scores, { userId: a.who })
    if (what === 'hide')
      return this.mofu.transaction(() => {
        const was = db.from(messages).where(messages.c.id.eq(a.id)).first()!
        this.mofu.delete(messages, { id: a.id })
        this.mofu.insert(messages, was, { hiddenFrom: a.from })
      })
    if (what === 'latest') return db.from(latest).orderBy(latest.c.channel.asc()).all()
    if (what === 'top') return db.from(top).orderBy(top.c.game.asc()).all()
    if (what === 'high') return db.from(high).orderBy(high.c.game.asc()).all()
    if (what === 'counts')
      return db.from(reactionCounts).orderBy(reactionCounts.c.messageId.asc(), reactionCounts.c.emoji.asc()).all()
    if (what === 'talks') return db.from(talks).orderBy(talks.c.channel.asc(), talks.c.userId.asc()).all()
    if (what === 'progress') return db.from(progress).orderBy(progress.c.list.asc()).all()
    if (what === 'sizes') return db.from(sizes).orderBy(sizes.c.channel.asc()).all()
    if (what === 'fail') return void (failing = a.times)
    if (what === 'broken') return void (broken = a.on)
    if (what === 'digest marks') return db.from(digestMarks).all()
    if (what === 'quick') return void (quick = a.on)
    if (what === 'spoil')
      return void this.ctx.storage.sql.exec(
        `update progress set done = 99; delete from reaction_counts; delete from talks where userId = 'bob'; insert into sizes (channel, messages, _mofu_arrival, _mofu_version, _mofu_metadata) select 'ghost', 5, 1, 1, '{"g":["x"]}'`,
      )
    if (what === 'lap')
      return this.mofu.insert(laps, {
        id: a.id,
        track: a.track,
        ms: a.ms,
        at: a.at,
        tags: a.tags ? JSON.stringify(a.tags) : null,
        day: a.day,
      })
    if (what === 'note') return this.mofu.insert(notes, { id: a.id, messageId: a.message, text: 'x'.repeat(a.size ?? 1) })
    if (what === 'swap notes')
      return this.mofu.transaction(() => {
        this.mofu.delete(notes, { id: a.out })
        this.mofu.insert(notes, { id: a.id, messageId: a.message, text: 'x'.repeat(a.size) })
      })
    if (what === 'paper') return this.mofu.insert(papers, { id: a.id, messageId: a.message, text: 'x'.repeat(a.size) })
    if (what === 'unpaper') return this.mofu.delete(papers, { id: a.id })
    if (what === 'digests')
      return db
        .from(digests)
        .select({ messageId: digests.c.messageId, size: sql<number>`length(${digests.c.text})` })
        .all()
    if (what === 'shouts')
      return db
        .from(shouts)
        .select({ channel: shouts.c.channel, size: sql<number>`length(${shouts.c.text})` })
        .all()
    if (what === 'shout')
      return this.mofu.insert(messages, { id: a.id, channel: a.channel, author: a.who, body: 'LOUD' + 'x'.repeat(a.size) })
    if (what === 'passed over') return passedOver.splice(0)
    if (what === 'unnote') return this.mofu.delete(notes, { id: a.id })
    if (what === 'waiting') return this.ctx.storage.sql.exec('select count(*) as n from mofu_events').one().n
    if (what === 'last notes')
      return db
        .from(lastNotes)
        .orderBy(lastNotes.c.id.asc())
        .select({ id: lastNotes.c.id })
        .all()
        .map((n) => n.id)
    if (what === 'last reactions') return db.from(lastReactions).orderBy(lastReactions.c.userId.asc()).all()
    if (what === 'relimit') {
      // The same rule with another `limit`, as after the app's code changed.
      const other = derived(workspace, (d) => [
        d.top({
          from: messages,
          into: recent,
          groupBy: { channel: messages.c.channel },
          orderBy: [arrival(messages).desc()],
          limit: a.limit,
          columns: { id: messages.c.id, body: messages.c.body, author: messages.c.author, at: arrival(messages) },
        }),
      ])
      return a.rebuild
        ? other.rebuild(this.mofu)
        : other.check(this.mofu).map((d) => [d.key.id, d.now ? 'missing' : 'not among them'])
    }
    if (what === 'recent')
      return db
        .from(recent)
        .orderBy(recent.c.channel.asc(), recent.c.at.desc())
        .select({ channel: recent.c.channel, id: recent.c.id, body: recent.c.body })
        .all()
    if (what === 'podium') return db.from(podium).orderBy(podium.c.ms.asc(), podium.c.lap.asc()).all()
    if (what === 'relap') return this.mofu.update(laps, { id: a.id }, { ms: a.ms })
    if (what === 'records')
      return db
        .from(records)
        .all()
        .map(({ tags, day, ...r }) => ({ ...r, tags: tags && JSON.parse(tags), day: day === null ? null : new Date(day) }))
    if (what === 'written')
      return this.ctx.storage.sql
        .exec(`select _mofu_version as v from ${a.table}`)
        .toArray()
        .map((r) => r.v)
    if (what === 'wide') return void (wide = a.on)
    if (what === 'seen')
      return db
        .from(talks)
        .where(isVisibleTo(talks, a.who))
        .orderBy(talks.c.userId.asc())
        .select({ userId: talks.c.userId })
        .all()
        .map((t) => t.userId)
    if (what === 'refused') {
      const said = (rules: Parameters<typeof derived<typeof workspace.tables>>[1]) => {
        try {
          return (derived(workspace, rules), 'taken')
        } catch (e) {
          return (e as Error).message
        }
      }
      return [
        said((d) => [
          d.aggregate({
            from: laps,
            into: fastest,
            groupBy: { track: laps.c.at as never },
            first: { orderBy: [laps.c.ms.asc()], columns: { place: laps.c.id, n: laps.c.ms } },
          }),
        ]),
        said((d) => [
          d.aggregate({
            from: laps,
            into: fastest,
            groupBy: { track: laps.c.track },
            values: { n: count() },
            first: { orderBy: [laps.c.ms.asc()], columns: { place: laps.c.id, n: laps.c.ms } },
          }),
        ]),
        said((d) => [
          d.aggregate({ from: laps, into: fastest, groupBy: { track: laps.c.track, place: laps.c.id }, values: { n: count() } }),
        ]),
        said((d) => [
          d.aggregate({
            from: reactions,
            into: progress,
            groupBy: { list: reactions.c.emoji },
            values: { total: count(), done: count() },
          }),
        ]),
        (() => {
          try {
            const stuck = serverTable<{ list: string }, never, 'stuck'>({ ...progress.spec, name: 'stuck' })
            const manifest = workspace.definition.manifest
            const child = {
              ...manifest.tables.find((t) => t.name === 'tasks')!,
              name: 'stuck',
              parent: { table: 'progress', by: ['list'] },
            }
            const orphans = {
              ...workspace,
              tables: { tasks, progress, stuck },
              definition: { ...workspace.definition, manifest: { ...manifest, tables: [...manifest.tables, child] } },
            }
            return (
              derived(orphans, (d) => [
                d.aggregate({
                  from: tasks,
                  into: progress,
                  groupBy: { list: tasks.c.list },
                  values: { total: count(), done: count() },
                }),
              ]),
              'taken'
            )
          } catch (e) {
            return (e as Error).message
          }
        })(),
        said((d) => [
          d.aggregate({ from: tasks, into: progress, groupBy: { list: tasks.c.list }, values: { total: count(), done: count() } }),
          d.aggregate({ from: tasks, into: progress, groupBy: { list: tasks.c.list }, values: { total: count(), done: count() } }),
        ]),
      ]
    }
    if (what === 'unlap') return this.mofu.delete(laps, { id: a.id })
    if (what === 'lap many')
      return this.mofu.transaction(
        () =>
          void Array.from({ length: a.rows }, (_, i) =>
            this.mofu.insert(laps, { id: `l${String(i).padStart(5, '0')}`, track: a.track, ms: 1000 + ((i * 7919) % 5000) }),
          ),
      )
    if (what === 'index laps') return void this.ctx.storage.sql.exec('create index laps_track_ms on laps (track, ms, id)')
    if (what === 'fastest') return db.from(fastest).orderBy(fastest.c.track.asc()).all()
    if (what === 'score many')
      return this.mofu.transaction(
        () =>
          void Array.from({ length: a.rows }, (_, i) =>
            this.mofu.insert(scores, { userId: `p${i}`, game: a.game, points: i % 1000 }),
          ),
      )
    if (what === 'spoil first')
      return void this.ctx.storage.sql.exec(
        `delete from latest; update top set leader = 'nobody'; update fastest set place = 'nobody'; update high set n = 9; delete from records`,
      )
    if (what === 'spoil recent')
      return void this.ctx.storage.sql.exec(
        `delete from recent where id = '1'; update recent set body = 'x' where id = '2'; insert into recent (channel, id, body, author, at, _mofu_arrival, _mofu_version, _mofu_metadata) select 'general', 'ghost', 'x', 'x', 1, 1, 1, '{"g":["x"]}'`,
      )
    if (what === 'empty') return void this.ctx.storage.sql.exec('delete from progress')
    if (what === 'unindex') return void this.ctx.storage.sql.exec('drop index tasks_list')
    if (what === 'check') return kept.check(this.mofu)
    if (what === 'rebuild') {
      const began = Date.now()
      const written = kept.rebuild(this.mofu)
      return { written, ms: Date.now() - began }
    }
    if (what === 'digest') return workspace.definition.digest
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
  mofu = actor(this.ctx, person, {
    connect: (identity) => (identity === this.ctx.id.name ? 'read' : null),
    writes: { items: 'server', item_counts: 'server', my_talks: 'server' },
    copies: [talking.with(this.env.WORKSPACES)],
  })
  async run(what: string): Promise<unknown> {
    if (what === 'talks') return this.mofu.db.from(myTalks).orderBy(myTalks.c.workspace.asc(), myTalks.c.channel.asc()).all()
    throw new Error(`there is no ${what}`)
  }
}

/** How many times the second of two writers throws before it takes a change: for a test. */
let stumbling = 0
/** An actor that is given its writers as its name says: most of them wrongly, for a test. */
export class WrongActor extends SyncActor<Env> {
  private as = this.ctx.id.name!
  mofu = actor(this.ctx, wrong, {
    connect: () => 'write',
    writes: { items: 'anyone', item_counts: this.as === 'anyone' ? 'anyone' : 'server', my_talks: 'server' },
    writers: [
      ...(this.as === 'copied' ? [{ tables: [myTalks], onChange() {} }] : [counted]),
      ...(this.as === 'twice' ? [{ tables: [itemCounts], onChange() {} }] : []),
      ...(this.as === 'asynchronous writer' ? [{ tables: [], onChange: (async () => {}) as unknown as () => undefined }] : []),
      ...(this.as === 'stumbling'
        ? [
            {
              tables: [],
              onChange() {
                if (stumbling-- > 0) throw new Error('not now')
              },
            },
          ]
        : []),
    ],
    ...(this.as === 'asynchronous' && { onChange: (async () => {}) as unknown as () => undefined }),
    ...(this.as === 'promise' && { onChange: () => Promise.resolve() as unknown as undefined }),
    ...(this.as === 'copied' && { copies: [talking.with(this.env.WORKSPACES)] }),
  })
  async run(what: string, a: any): Promise<unknown> {
    if (what === 'add') return this.mofu.insert(items, { id: a.id, kind: a.kind })
    if (what === 'stumble') return void (stumbling = a.times)
    if (what === 'counts') return this.mofu.db.from(itemCounts).all()
    if (what === 'items') return this.mofu.db.from(items).all().length
    if (what === 'waiting') return this.ctx.storage.sql.exec('select count(*) as n from mofu_events').one().n
    throw new Error(`there is no ${what}`)
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === '/up') return new Response('yes')
    const [, kind, name, what] = url.pathname.split('/').map(decodeURIComponent)
    if (kind === 'sync')
      return routeSync(request, { actors: { workspace: env.WORKSPACES, person: env.PEOPLE }, identity: url.searchParams.get('as') })
    try {
      const actor = (kind === 'workspace' ? env.WORKSPACES : kind === 'wrong' ? env.WRONG : env.PEOPLE).getByName(
        name!,
      ) as unknown as { run(what: string, a: unknown): Promise<unknown> }
      return Response.json((await actor.run(what!, await request.json())) ?? null)
    } catch (e) {
      return Response.json({ error: String(e) })
    }
  },
} satisfies ExportedHandler<Env>
