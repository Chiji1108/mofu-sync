import { actor, copy, memberOf, routeSync, SyncActor, type Changes } from '../src/index.ts'
import { workspace, person, users as members, jobs as tasks, messages, talks, myTasks, myTalks } from './generated.ts'

const assigned = copy('assigned', {
  from: tasks,
  into: myTasks,
  actor: 'assignee',
  source: 'workspace',
  columns: { task_id: 'id', title: 'title', done: 'done' },
})
const talking = copy('talking', {
  from: talks,
  into: myTalks,
  actor: 'userId',
  source: 'workspace',
  columns: { channel: 'channel', last: 'last', unread: 'unread' },
})
type Env = { WORKSPACES: DurableObjectNamespace<WorkspaceActor>; PEOPLE: DurableObjectNamespace<PersonActor> }
export class WorkspaceActor extends SyncActor<Env> {
  mofu = actor(this.ctx, workspace, {
    connect: memberOf(members.c.userId),
    writes: { users: 'server', jobs: 'anyone', messages: 'anyone', talks: 'server' },
    onChange: (changes) => this.summarize(changes),
    copies: [assigned.with(this.env.PEOPLE), talking.with(this.env.PEOPLE)],
  })
  /** Each member's row of a channel, as a message comes to it. Their own they have read. */
  private summarize({ changes }: Changes<typeof workspace>) {
    const { db } = this.mofu
    for (const c of changes) {
      if (c.table !== 'messages' || c.kind !== 'insert') continue
      const { channel, author, body: last } = c.row
      for (const { userId } of db.from(members).all()) {
        const was = db.from(talks).where({ channel, userId }).first()
        const unread = userId === author ? 0 : (was?.unread ?? 0) + 1
        if (was) this.mofu.update(talks, { channel, userId }, { last, unread })
        else this.mofu.insert(talks, { channel, userId, last, unread }, { visibleTo: [userId] })
      }
    }
  }
  async run(what: string, a: any): Promise<unknown> {
    const { db } = this.mofu
    if (what === 'seed')
      return this.mofu.transaction(() => {
        for (let i = 0; i < a.count; i++) {
          const who = 'user' + String(i).padStart(3, '0')
          this.mofu.insert(members, { userId: who })
          this.mofu.insert(tasks, { id: who, title: who, assignee: who })
        }
      })
    if (what === 'join') return this.mofu.insert(members, { userId: a.who })
    if (what === 'leave') return this.mofu.delete(members, { userId: a.who })
    if (what === 'recheck') return this.mofu.recheckAccess(a.who)
    if (what === 'task') return this.mofu.insert(tasks, { id: a.id, title: a.title, assignee: a.to ?? null }, a.visibility)
    if (what === 'assign') return this.mofu.update(tasks, { id: a.id }, { assignee: a.to })
    if (what === 'retitle') return this.mofu.update(tasks, { id: a.id }, { title: a.title })
    if (what === 'retitle many')
      return void Array.from({ length: a.times }, (_, i) => this.mofu.update(tasks, { id: a.id }, { title: `${a.title} ${i}` }))
    if (what === 'drop') return this.mofu.delete(tasks, { id: a.id })
    if (what === 'say')
      return this.mofu.insert(messages, { id: crypto.randomUUID(), channel: a.channel, author: a.who, body: a.body })
    if (what === 'read') return this.mofu.update(talks, { channel: a.channel, userId: a.who }, { unread: 0 })
    if (what === 'end') return this.destroy()
    if (what === 'owed') return this.ctx.storage.sql.exec('select copy, actor from _mofu_copies_owed order by 1, 2').toArray()
    if (what === 'sent') return this.copiesSent
    if (what === 'talks') return db.from(talks).count()
    throw new Error(`there is no ${what}`)
  }
}

export class PersonActor extends SyncActor<Env> {
  mofu = actor(this.ctx, person, {
    // It may write, so that what keeps a copy from being written is seen to be the table's own rule.
    connect: (identity) => (identity === this.ctx.id.name ? 'write' : null),
    writes: { my_tasks: 'server', my_talks: 'server' },
    copies: [assigned.with(this.env.WORKSPACES), talking.with(this.env.WORKSPACES)],
  })
  private fails = 0
  private loseAck = false
  override copied(...sent: Parameters<SyncActor['copied']>) {
    if (this.fails-- > 0) throw new Error('not now')
    super.copied(...sent)
    if (this.loseAck) {
      this.loseAck = false
      throw new Error('lost acknowledgement')
    }
  }
  async run(what: string, a: any): Promise<unknown> {
    const { db } = this.mofu
    if (what === 'tasks')
      return db
        .from(myTasks)
        .orderBy(myTasks.c.workspace.asc(), myTasks.c.task_id.asc())
        .all()
        .map(({ task_id, ...r }) => ({ ...r, taskId: task_id }))
    if (what === 'talks') return db.from(myTalks).orderBy(myTalks.c.workspace.asc(), myTalks.c.channel.asc()).all()
    if (what === 'replay') return this.copied('assigned', a.from, a.version, a.rows)
    if (what === 'lose') return void (this.loseAck = true)
    if (what === 'fail') return void (this.fails = a.times)
    if (what === 'end') return this.destroy()
    if (what === 'digest') return person.definition.digest
    if (what === 'version') return this.ctx.storage.sql.exec('select max(_mofu_version) as v from my_tasks').one().v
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
      const actor = kind === 'workspace' ? env.WORKSPACES.getByName(name!) : env.PEOPLE.getByName(name!)
      return Response.json((await actor.run(what!, await request.json())) ?? null)
    } catch (e) {
      return Response.json({ error: String(e) })
    }
  },
} satisfies ExportedHandler<Env>
