import { identityOf } from '@mofu-sync/better-auth'
import { d1 } from '@mofu-sync/d1'
import { actor, toActor } from '@mofu-sync/durable-objects'
import { auth } from './auth.ts'
import type { WorkspaceActor } from './workspace.ts'

export { WorkspaceActor } from './workspace.ts'

type Env = { WORKSPACES: DurableObjectNamespace<WorkspaceActor>; CONTROL: D1Database; AUTH: D1Database; AUTH_SECRET: string }

// The name of the sync actor a request is for: /sync/workspaces/3f9c… is for workspaces/3f9c…
const workspaceOf = (request: Request) => new URL(request.url).pathname.slice('/sync/'.length)

export default {
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url)
    // Signing up, in and out: Better Auth's own routes.
    if (url.pathname.startsWith('/api/auth/')) return auth(env).handler(request)

    const identity = await identityOf(auth(env), request)
    if (!identity) return new Response(null, { status: 401 })

    // A workspace is made: a name no one can guess, and whoever asked as its owner.
    if (request.method === 'POST' && url.pathname === '/workspaces') {
      const name = `workspaces/${crypto.randomUUID()}`
      const workspace = await actor({ actors: env.WORKSPACES, name, control: d1(env.CONTROL) })
      await workspace.create(identity)
      return Response.json({ name })
    }

    return toActor(request, {
      actors: env.WORKSPACES,
      name: workspaceOf(request),
      control: d1(env.CONTROL),
      identity,
    })
  },
}
