import { routeSync } from '@mofu-sync/durable-objects'
import { channels, members, messages, reads, tasks, unreads } from '../../../../examples/workspace/server/schema.ts'
import { myTasks } from '../../../../examples/workspace/server/schema.ts'
import { PersonActor as Person } from '../../../../examples/workspace/server/person.ts'
import { kept, WorkspaceActor as Workspace } from '../../../../examples/workspace/server/workspace.ts'

// The example app's two actors as they are, with what a test asks of them: a device's writes are made here as the server's own.

export class WorkspaceActor extends Workspace {
  async run(what: string, a: any): Promise<unknown> {
    const { db } = this.mofu
    const general = () => db.from(channels).first()!.id
    if (what === 'create') return this.create(a.who)
    if (what === 'invite') return this.invite(a.by, a.who)
    if (what === 'remove') return this.remove(a.by, a.who)
    if (what === 'task') return this.mofu.insert(tasks, { id: a.id, title: a.title, assignee: a.assignee })
    if (what === 'retask') return this.mofu.update(tasks, { id: a.id }, a.values)
    if (what === 'untask') return this.mofu.delete(tasks, { id: a.id })
    if (what === 'say')
      return this.mofu.insert(
        messages,
        { id: a.id, channelId: general(), author: a.who, body: a.body },
        a.hiddenFrom && { hiddenFrom: a.hiddenFrom },
      )
    if (what === 'unsay') return this.mofu.delete(messages, { id: a.id })
    if (what === 'read')
      return this.mofu.insert(
        reads,
        { channelId: general(), userId: a.who, readTo: Number.MAX_SAFE_INTEGER },
        { visibleTo: [a.who] },
      )
    if (what === 'channel') return this.mofu.insert(channels, { id: a.id, name: a.id })
    if (what === 'unreads')
      return db
        .from(channels)
        .orderBy(channels.c.name.asc())
        .all()
        .flatMap(({ id, name }) =>
          db
            .from(unreads)
            .where({ channelId: id })
            .orderBy(unreads.c.userId.asc())
            .all()
            .map(({ userId, unread }) => ({ channel: name, userId, unread })),
        )
    if (what === 'members') return db.from(members).all()
    if (what === 'check') return kept.check(this.mofu)
    throw new Error(`there is no ${what}`)
  }
}

export class PersonActor extends Person {
  async run(what: string): Promise<unknown> {
    if (what === 'tasks') return this.mofu.db.from(myTasks).orderBy(myTasks.c.workspace.asc(), myTasks.c.taskId.asc()).all()
    throw new Error(`there is no ${what}`)
  }
}

type Env = { WORKSPACES: DurableObjectNamespace<WorkspaceActor>; PEOPLE: DurableObjectNamespace<PersonActor> }
export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === '/up') return new Response('yes')
    const [, kind, name, what] = url.pathname.split('/').map(decodeURIComponent)
    if (kind === 'sync')
      return routeSync(request, { actors: { workspace: env.WORKSPACES, person: env.PEOPLE }, identity: url.searchParams.get('as') })
    try {
      const actor = (kind === 'workspace' ? env.WORKSPACES : env.PEOPLE).getByName(name!) as unknown as {
        run(what: string, a: unknown): Promise<unknown>
      }
      return Response.json((await actor.run(what!, await request.json())) ?? null)
    } catch (e) {
      return Response.json({ error: String(e) })
    }
  },
} satisfies ExportedHandler<Env>
