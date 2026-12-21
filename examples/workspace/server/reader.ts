import { projection } from '@mofu-sync/d1'
import { workspace } from './schema.ts'
import type { WorkspaceActor } from './workspace.ts'
import { liveWorkspaces } from './workspaces.ts'

// A Worker's binding to a stream writes to it and does not read: the reader has the stream's address and a token that may consume.
type Env = {
  CHANGES_URL: string
  CHANGES_TOKEN: string
  SEARCH: D1Database
  DB: D1Database
  WORKSPACES: DurableObjectNamespace<WorkspaceActor>
}

// A Worker of its own, on a timer: it keeps the messages and the members of every workspace in one database.
export default projection<Env>((env) => ({
  from: { endpoint: env.CHANGES_URL, token: env.CHANGES_TOKEN },
  to: env.SEARCH,
  definition: workspace.definition,
  // Whom to ask for everything again, where it is new or has missed some.
  actors: { namespace: env.WORKSPACES, ids: () => liveWorkspaces(env) },
}))
