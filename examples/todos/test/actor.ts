import { routeSync } from '@mofu-sync/durable-objects'
import { lists, todos } from '../server/schema.ts'
import { PersonActor } from '../server/person.ts'

// The example's actor in workerd. The Worker before it has no sign-in: whoever asks is the person whose actor it is.

export class TestActor extends PersonActor {
  rows() {
    const { db } = this.mofu
    return { lists: db.select().from(lists).all(), todos: db.select().from(todos).all() }
  }
}
type Env = { ACTORS: DurableObjectNamespace<TestActor> }
export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url)
    const id = pathname.split('/').at(-1)!
    if (pathname === '/up') return new Response('yes')
    if (pathname.startsWith('/sync/')) return routeSync(request, { actors: { person: env.ACTORS }, identity: id })
    return Response.json(await env.ACTORS.getByName(id).rows())
  },
} satisfies ExportedHandler<Env>
