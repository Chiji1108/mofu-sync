import { toActor } from '../src/index.ts'
import type { TestActor } from '../test/actor.ts'

export { TestActor } from '../test/actor.ts'

// The tests' actor, where anyone could reach it: nothing is answered without the key it was deployed with.

type Env = { ACTORS: DurableObjectNamespace<TestActor>; KEY?: string }
export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (!env.KEY || url.searchParams.get('key') !== env.KEY) return new Response('no', { status: 403 })
    const actor = env.ACTORS.get(env.ACTORS.idFromName(url.searchParams.get('actor') ?? 'one'))
    if (!url.pathname.startsWith('/do/')) return toActor(request, { actor, identity: 'alice' })
    try {
      return await actor.fetch(request)
    } catch (e) {
      return Response.json({ error: String(e) }, { status: 500 })
    }
  },
} satisfies ExportedHandler<Env>
