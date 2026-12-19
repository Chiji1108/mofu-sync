import { define, synced } from '@mofu-sync/drizzle'
import { and, eq, sql } from 'drizzle-orm'
import { integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { copy } from '@mofu-sync/drizzle'
import { memberOf, mofu, routeSync, SyncActor, type Changes } from '../src/index.ts'

// A workspace and a person, as the example has them, with what is between them said once: a person's tasks out of every
// workspace, and the channels they are in with how much of each is unread.

// ---- the workspace's tables
const members = synced(sqliteTable('members', { userId: text('user_id').primaryKey() }))
const tasks = synced(sqliteTable('tasks', { id: text().primaryKey(), title: text().notNull(), done: integer({ mode: 'boolean' }).notNull().default(false), assignee: text() }))
const messages = synced(sqliteTable('messages', { id: text().primaryKey(), channel: text().notNull(), author: text().notNull(), body: text().notNull() }))
/** One for each member and channel: what a list of channels shows. Written by the server, as messages come and are read. */
const talks = synced(sqliteTable('talks', { channel: text().notNull(), userId: text('user_id').notNull(), last: text().notNull(), unread: integer().notNull() }, (t) => [primaryKey({ columns: [t.channel, t.userId] })]))

// ---- the person's
const myTasks = synced(sqliteTable('my_tasks', { workspace: text().notNull(), taskId: text('task_id').notNull(), title: text().notNull(), done: integer({ mode: 'boolean' }).notNull() }, (t) => [primaryKey({ columns: [t.workspace, t.taskId] })]))
const myTalks = synced(sqliteTable('my_talks', { workspace: text().notNull(), channel: text().notNull(), last: text().notNull(), unread: integer().notNull() }, (t) => [primaryKey({ columns: [t.workspace, t.channel] })]))

// ---- what is between them
const assigned = copy('assigned', { from: tasks, into: myTasks, actor: tasks.assignee, source: myTasks.workspace, columns: { taskId: tasks.id, title: tasks.title, done: tasks.done } })
const talking = copy('talking', { from: talks, into: myTalks, actor: talks.userId, source: myTalks.workspace, columns: { channel: talks.channel, last: talks.last, unread: talks.unread } })

export const workspace = define('workspace', { members, tasks, messages, talks })
export const person = define('person', { myTasks, myTalks })
type Env = { WORKSPACES: DurableObjectNamespace<WorkspaceActor>; PEOPLE: DurableObjectNamespace<PersonActor> }
const create = (ctx: DurableObjectState, tables: string[]) => async () => void tables.forEach((t) => ctx.storage.sql.exec(`create table if not exists ${t}`))

export class WorkspaceActor extends SyncActor<Env> {
  mofu = mofu(this.ctx, {
    definition: workspace,
    migrate: create(this.ctx, [
      'members (user_id text primary key not null)',
      'tasks (id text primary key not null, title text not null, done integer not null default 0, assignee text)',
      'messages (id text primary key not null, channel text not null, author text not null, body text not null)',
      'talks (channel text not null, user_id text not null, last text not null, unread integer not null, primary key (channel, user_id))',
    ]),
    connect: memberOf(members.userId),
    write: { members: 'server', tasks: 'anyone', messages: 'anyone', talks: 'server' },
    onChange: (changes) => this.summarize(changes),
    copies: [assigned.with(this.env.PEOPLE), talking.with(this.env.PEOPLE)],
  })
  /** Each member's row of a channel, as a message comes to it. Their own they have read. */
  private summarize({ changes }: Changes<typeof workspace>) {
    const { db } = this.mofu
    for (const c of changes) {
      if (c.table !== 'messages' || c.kind !== 'insert') continue
      const { channel, author, body: last } = c.row
      for (const { userId } of db.select().from(members).all()) {
        const was = db.select().from(talks).where(and(eq(talks.channel, channel), eq(talks.userId, userId))).get()
        const unread = userId === author ? 0 : (was?.unread ?? 0) + 1
        if (was) this.mofu.update(talks, { channel, userId }, { last, unread })
        else this.mofu.insert(talks, { channel, userId, last, unread }, { visibleTo: [userId] })
      }
    }
  }
  async run(what: string, a: any): Promise<unknown> {
    const { db } = this.mofu
    if (what === 'join') return this.mofu.insert(members, { userId: a.who })
    if (what === 'leave') return this.mofu.delete(members, { userId: a.who })
    if (what === 'recheck') return this.mofu.recheckAccess(a.who)
    if (what === 'task') return this.mofu.insert(tasks, { id: a.id, title: a.title, assignee: a.to ?? null }, a.visibility)
    if (what === 'assign') return this.mofu.update(tasks, { id: a.id }, { assignee: a.to })
    if (what === 'retitle') return this.mofu.update(tasks, { id: a.id }, { title: a.title })
    if (what === 'retitle many') return void Array.from({ length: a.times }, (_, i) => this.mofu.update(tasks, { id: a.id }, { title: `${a.title} ${i}` }))
    if (what === 'drop') return this.mofu.delete(tasks, { id: a.id })
    if (what === 'say') return this.mofu.insert(messages, { id: crypto.randomUUID(), channel: a.channel, author: a.who, body: a.body })
    if (what === 'read') return this.mofu.update(talks, { channel: a.channel, userId: a.who }, { unread: 0 })
    if (what === 'end') return this.destroy()
    if (what === 'owed') return this.ctx.storage.sql.exec('select copy, actor from _mofu_copies_owed order by 1, 2').toArray()
    if (what === 'sent') return this.copiesSent
    if (what === 'talks') return db.select({ n: sql<number>`count(*)` }).from(talks).get()!.n
    throw new Error(`there is no ${what}`)
  }
}

export class PersonActor extends SyncActor<Env> {
  mofu = mofu(this.ctx, {
    definition: person,
    migrate: create(this.ctx, [
      'my_tasks (workspace text not null, task_id text not null, title text not null, done integer not null, primary key (workspace, task_id))',
      'my_talks (workspace text not null, channel text not null, last text not null, unread integer not null, primary key (workspace, channel))',
    ]),
    // It may write, so that what keeps a copy from being written is seen to be the table's own rule.
    connect: (identity) => (identity === this.ctx.id.name ? 'write' : null),
    write: { myTasks: 'server', myTalks: 'server' },
    copies: [assigned.with(this.env.WORKSPACES), talking.with(this.env.WORKSPACES)],
  })
  private fails = 0
  override copied(...sent: Parameters<SyncActor['copied']>) {
    if (this.fails-- > 0) throw new Error('not now')
    super.copied(...sent)
  }
  async run(what: string, a: any): Promise<unknown> {
    const { db } = this.mofu
    if (what === 'tasks') return db.select().from(myTasks).orderBy(myTasks.workspace, myTasks.taskId).all()
    if (what === 'talks') return db.select().from(myTalks).orderBy(myTalks.workspace, myTalks.channel).all()
    if (what === 'fail') return void (this.fails = a.times)
    if (what === 'end') return this.destroy()
    if (what === 'digest') return person.digest
    if (what === 'version') return this.ctx.storage.sql.exec('select max(_mofu_version) as v from my_tasks').one().v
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
      const actor = kind === 'workspace' ? env.WORKSPACES.getByName(name!) : env.PEOPLE.getByName(name!)
      return Response.json((await actor.run(what!, await request.json())) ?? null)
    } catch (e) {
      return Response.json({ error: String(e) })
    }
  },
} satisfies ExportedHandler<Env>
