import { and, eq, isNotNull } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/d1'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import type { WorkspaceActor } from './workspace.ts'

// The app's own list of its workspaces, in its own database. A Durable Object is found by its name and by nothing else, and
// Mofu keeps no list: whoever must reach every workspace, to fill a search or to end one, finds them here. The sync never reads it.

type Env = { DB: D1Database; WORKSPACES: DurableObjectNamespace<WorkspaceActor> }

export const workspaces = sqliteTable('workspaces', {
  name: text().primaryKey(),
  live: integer({ mode: 'boolean' }).notNull().default(true),
  // What is still to be asked of it. It stays until the workspace has answered.
  due: text({ enum: ['tellAgain', 'end'] }),
})

// Listed first: a name with no workspace behind it harms nothing, and a workspace no one has listed is not found again.
export async function makeWorkspace(env: Env, owner: string) {
  const name = `workspaces/${crypto.randomUUID()}`
  await drizzle(env.DB).insert(workspaces).values({ name })
  await env.WORKSPACES.getByName(name).create(owner)
  return name
}

export async function endWorkspace(env: Env, name: string) {
  await drizzle(env.DB).update(workspaces).set({ live: false, due: 'end' }).where(eq(workspaces.name, name))
}

// For a projection that is new, or has missed some.
export async function tellAllAgain(env: Pick<Env, 'DB'>) {
  await drizzle(env.DB).update(workspaces).set({ due: 'tellAgain' }).where(eq(workspaces.live, true))
}

// On a timer, some at a time: each is asked, and then taken off. Stopped in between, it is asked twice, which does no harm.
export async function askWorkspaces(env: Env) {
  const db = drizzle(env.DB)
  for (const { name, due } of await db.select().from(workspaces).where(isNotNull(workspaces.due)).limit(200)) {
    try {
      await env.WORKSPACES.getByName(name)[due!]()
      await db.update(workspaces).set({ due: null }).where(and(eq(workspaces.name, name), eq(workspaces.due, due!)))
    } catch (error) {
      console.error(name, error) // It stays due. One that fails does not hold up the others.
    }
  }
}
