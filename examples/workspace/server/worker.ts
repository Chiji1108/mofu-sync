import { d1 } from '@mofu-sync/d1'
import { toActor } from '@mofu-sync/durable-objects'

export { WorkspaceActor } from './workspace.ts'

type Env = { WORKSPACES: DurableObjectNamespace; CONTROL: D1Database }

declare function identityOf(request: Request): Promise<string | null>
declare function workspaceOf(request: Request): string

export default {
  async fetch(request: Request, env: Env) {
    const identity = await identityOf(request)
    if (!identity) return new Response(null, { status: 401 })
    return toActor(request, {
      actors: env.WORKSPACES,
      name: workspaceOf(request),
      control: d1(env.CONTROL),
      identity,
    })
  },
}
