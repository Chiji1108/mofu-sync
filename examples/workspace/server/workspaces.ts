import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/d1'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import type { WorkspaceActor } from './workspace.ts'

// The app's own list of its workspaces, in its own database. A Durable Object is found by its name and by nothing else, and
// Mofu keeps no list: whoever must reach every workspace, to fill a search or to end one, finds them here. The sync never reads it.

type Env = { DB: D1Database; WORKSPACES: DurableObjectNamespace<WorkspaceActor> }

export const workspaces = sqliteTable('workspaces', {
  id: text().primaryKey(),
  live: integer({ mode: 'boolean' }).notNull().default(true),
})

// Listed first: an id with no workspace behind it harms nothing, and a workspace no one has listed is not found again.
export async function makeWorkspace(env: Env, owner: string) {
  const id = crypto.randomUUID()
  await drizzle(env.DB).insert(workspaces).values({ id })
  await env.WORKSPACES.getByName(id).create(owner)
  return id
}

// Asked again, it comes to the same: where it fails halfway, it is asked again.
export async function endWorkspace(env: Env, id: string) {
  await env.WORKSPACES.getByName(id).destroy()
  await drizzle(env.DB).update(workspaces).set({ live: false }).where(eq(workspaces.id, id))
}

export const liveWorkspaces = async (env: Pick<Env, 'DB'>) =>
  (await drizzle(env.DB).select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.live, true))).map((w) => w.id)
