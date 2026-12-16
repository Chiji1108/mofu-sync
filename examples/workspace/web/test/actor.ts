import { eq } from 'drizzle-orm'
import { toActor } from '../../../../packages/durable-objects/src/index.ts'
import { channels, members, messages, reactions, reads } from '../../server/schema.ts'
import { WorkspaceActor } from '../../server/workspace.ts'

// The example's workspace in workerd, over `proposed.ts`. The Worker before it has no sign-in: who asks is in the address.

export class TestActor extends WorkspaceActor {
  async do(what: string, a: { who: string; channelId: string; from: number; rows: number }): Promise<unknown> {
    const { db } = this.mofu
    if (what === 'create') {
      this.create('alice')
      this.mofu.insert(members, { userId: 'bob', role: 'member' })
      return db.select().from(channels).get()!.id
    }
    if (what === 'channel') return this.mofu.insert(channels, { id: a.channelId, name: a.channelId })
    if (what === 'say') return this.mofu.transaction(() => {
      for (let i = 0; i < a.rows; i++) this.mofu.insert(messages, { id: `${a.channelId}-${a.from + i}`, channelId: a.channelId, author: a.who, body: `line ${a.from + i}` })
    })
    if (what === 'invite') return this.invite('alice', a.who)
    if (what === 'remove') return this.remove('alice', a.who)
    if (what === 'members') return db.select().from(members).all()
    if (what === 'delete') return this.mofu.delete(messages, { id: `${a.channelId}-${a.from}` })
    if (what === 'messages') return db.select().from(messages).where(eq(messages.channelId, a.channelId)).all()
    if (what === 'react') return this.mofu.insert(reactions, { messageId: `${a.channelId}-${a.from}`, userId: a.who, emoji: '🎉' })
    if (what === 'reactions') return db.select().from(reactions).all()
    if (what === 'reads') return db.select().from(reads).all()
    throw new Error(`there is no ${what}`)
  }
}

type Env = { ACTORS: DurableObjectNamespace<TestActor> }
export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === '/up') return new Response('yes')
    const [, what, id, more] = /^(.*)\/workspaces\/([^/]+)\/?(.*)$/.exec(url.pathname)!
    const actor = env.ACTORS.getByName(`workspaces/${id}`)
    const identity = url.searchParams.get('as')!
    // As `server/worker.ts` has them.
    if (what === '/sync') return toActor(request, { actor, identity })
    if (what === '') {
      const said = more === 'search' ? await actor.search(identity, url.searchParams.get('q') ?? '') : await actor.unreadIn(identity)
      return said ? Response.json(said) : new Response(null, { status: 403 })
    }
    return Response.json((await actor.do(more!, await request.json())) ?? null)
  },
} satisfies ExportedHandler<Env>
