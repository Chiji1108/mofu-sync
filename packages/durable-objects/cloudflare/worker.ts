import { toActor } from '../src/actor.ts'
import type { TestActor } from '../test/actor.ts'

import type { WorkspaceActor } from '../../derived/test/app.ts'

export { TestActor } from '../test/actor.ts'
// The workspace of `@mofu-sync/derived`'s tests, for what a rebuild costs: under /derived/.
export { PersonActor, WorkspaceActor, WrongActor } from '../../derived/test/app.ts'

// The tests' actor, where anyone could reach it: nothing is answered without the key it was deployed with.

type Env = { KEY?: string; WORKSPACES: DurableObjectNamespace<WorkspaceActor> }
type Exports = { TestActor: DurableObjectNamespace<TestActor> }
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (!env.KEY || url.searchParams.get('key') !== env.KEY) return new Response('no', { status: 403 })
    if (url.pathname.startsWith('/derived/')) {
      const [, , name, what] = url.pathname.split('/').map(decodeURIComponent)
      try {
        return Response.json((await env.WORKSPACES.getByName(name!).run(what!, await request.json())) ?? null)
      } catch (e) {
        return Response.json({ error: String(e) }, { status: 500 })
      }
    }
    const { TestActor } = ctx.exports as unknown as Exports
    const actor = TestActor.getByName(url.searchParams.get('actor') ?? 'one')
    if (!url.pathname.startsWith('/do/')) return toActor(request, { actor, identity: 'alice' })
    try {
      return await actor.fetch(request)
    } catch (e) {
      return Response.json({ error: String(e) }, { status: 500 })
    }
  },
} satisfies ExportedHandler<Env>
