import { projection } from '@mofu-sync/d1'
import type { Stream } from '@mofu-sync/durable-objects'
import { workspace } from './sync.ts'
import type { WorkspaceActor } from './workspace.ts'
import { liveWorkspaces } from './workspaces.ts'

type Env = { CHANGES: Stream; SEARCH: D1Database; DB: D1Database; WORKSPACES: DurableObjectNamespace<WorkspaceActor> }

// A Worker of its own, on a timer: it keeps the messages and the members of every workspace in one database.
export default projection<Env>((env) => ({
  from: env.CHANGES,
  to: env.SEARCH,
  definition: workspace,
  // Whom to ask for everything again, where it is new or has missed some.
  actors: { namespace: env.WORKSPACES, ids: () => liveWorkspaces(env) },
}))
