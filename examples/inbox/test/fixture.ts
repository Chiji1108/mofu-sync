import { Group as GroupActor, sync, User, views } from '../actors.ts'
import { messages, summaries } from '../generated/server.ts'
export { User }

// Helpers available only in the local workerd test.
export class Group extends GroupActor {
  hidden(id: string, author: string, member: string) {
    this.mofu.insert(messages, { id, author, body: 'private', sentAt: Date.now() }, { hiddenFrom: [member] })
  }
  audit() {
    return { differences: views.check(this.mofu), count: this.mofu.db.from(summaries).count() }
  }
  rebuild() {
    for (const { member } of this.mofu.db.from(summaries).all()) this.mofu.delete(summaries, { member })
    return views.rebuild(this.mofu)
  }
}
type Env = { GROUPS: DurableObjectNamespace<Group>; USERS: DurableObjectNamespace<User> }
export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url)
    if (pathname === '/up') return new Response('up')
    if (pathname.startsWith('/sync/'))
      return sync(request, env, (req) => {
        const identity = req.headers.get('authorization')?.slice('Bearer '.length)
        return identity ? { identity } : null
      })
    const { group, member, id, author } = await request.json<{ group: string; member: string; id: string; author: string }>()
    const target = env.GROUPS.getByName(group)
    switch (pathname) {
      case '/join':
        await target.join(member)
        break
      case '/leave':
        await target.leave(member)
        break
      case '/read':
        return Response.json(await target.markRead(member, id))
      case '/hidden':
        await target.hidden(id, author, member)
        break
      case '/audit':
        return Response.json(await target.audit())
      case '/rebuild':
        return Response.json(await target.rebuild())
      default:
        return new Response(null, { status: 404 })
    }
    return Response.json(true)
  },
} satisfies ExportedHandler<Env>
