import { routeSync } from '@mofu-sync/durable-objects'
import { channels, members, messages, reactions, reads } from '../../server/schema.ts'
import type { PersonActor } from '../../server/person.ts'
import { WorkspaceActor } from '../../server/workspace.ts'

export { LocalStream } from '../../server/local.ts'
export { PersonActor } from '../../server/person.ts'

// The example's actors in workerd. The Worker before them has no sign-in: who asks is in the address.

export class TestWorkspace extends WorkspaceActor {
  async do(
    what: string,
    a: { who: string; channelId: string; name?: string; from: number; rows: number; visibleTo?: string[] },
  ): Promise<unknown> {
    const { db } = this.mofu
    if (what === 'create') {
      this.create('alice')
      this.mofu.insert(members, { userId: 'bob', role: 'member' })
      return db.from(channels).first()!.id
    }
    if (what === 'channel')
      return this.mofu.insert(
        channels,
        { id: a.channelId, name: a.name ?? a.channelId },
        a.visibleTo ? { visibleTo: a.visibleTo } : {},
      )
    if (what === 'say')
      return this.mofu.transaction(() => {
        for (let i = 0; i < a.rows; i++)
          this.mofu.insert(messages, {
            id: `${a.channelId}-${a.from + i}`,
            channelId: a.channelId,
            author: a.who,
            body: `line ${a.from + i}`,
          })
      })
    if (what === 'invite') return this.invite('alice', a.who)
    if (what === 'remove') return this.remove('alice', a.who)
    if (what === 'members') return db.from(members).all()
    if (what === 'delete') return this.mofu.delete(messages, { id: `${a.channelId}-${a.from}` })
    if (what === 'messages') return db.from(messages).where({ channelId: a.channelId }).all()
    if (what === 'react') return this.mofu.insert(reactions, { messageId: `${a.channelId}-${a.from}`, userId: a.who, emoji: '🎉' })
    if (what === 'reactions') return db.from(reactions).all()
    if (what === 'reads') return db.from(reads).all()
    throw new Error(`there is no ${what}`)
  }
}

type Env = { WORKSPACES: DurableObjectNamespace<TestWorkspace>; PEOPLE: DurableObjectNamespace<PersonActor>; FILES: R2Bucket }
export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === '/up') return new Response('yes')
    const identity = url.searchParams.get('as')!
    // As `server/worker.ts` has them.
    if (url.pathname.startsWith('/sync/'))
      return routeSync(request, { actors: { workspace: env.WORKSPACES, person: env.PEOPLE }, identity, bucket: env.FILES })
    const [, what, id, more] = /^(.*)\/workspaces\/([^/]+)\/(.*)$/.exec(url.pathname)!
    const actor = env.WORKSPACES.getByName(id!)
    if (what === '') {
      const said = await actor.search(identity, url.searchParams.get('q') ?? '')
      return said ? Response.json(said) : new Response(null, { status: 403 })
    }
    return Response.json((await actor.do(more!, await request.json())) ?? null)
  },
} satisfies ExportedHandler<Env>
