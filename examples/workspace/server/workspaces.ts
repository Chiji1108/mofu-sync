import type { WorkspaceActor } from './workspace.ts'

// The app's own list of its workspaces, in its own database. A Durable Object is found by its name and by nothing else, and
// Mofu keeps no list: whoever must reach every workspace, to fill a search or to end one, finds them here. The sync never reads it.

type Env = { DB: D1Database; WORKSPACES: DurableObjectNamespace<WorkspaceActor> }

// Listed first: an id with no workspace behind it harms nothing, and a workspace no one has listed is not found again.
export async function makeWorkspace(env: Env, owner: string) {
  const id = crypto.randomUUID()
  await env.DB.prepare('INSERT INTO workspaces (id) VALUES (?)').bind(id).run()
  await env.WORKSPACES.getByName(id).create(owner)
  return id
}

// Asked again, it comes to the same: where it fails halfway, it is asked again.
export async function endWorkspace(env: Env, id: string) {
  await env.WORKSPACES.getByName(id).destroy()
  await env.DB.prepare('UPDATE workspaces SET live=0 WHERE id=?').bind(id).run()
}

export const liveWorkspaces = async (env: Pick<Env, 'DB'>) =>
  (await env.DB.prepare('SELECT id FROM workspaces WHERE live=1').all<{ id: string }>()).results.map((w) => w.id)
