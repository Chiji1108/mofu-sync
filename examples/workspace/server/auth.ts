import { SessionDirectory } from '@mofu-sync/auth'
import { betterAuthSync } from '@mofu-sync/better-auth'
import { betterAuth } from 'better-auth'
import { bearer } from 'better-auth/plugins'
import type { PersonActor } from './person.ts'
import type { WorkspaceActor } from './workspace.ts'

type Actors = {
  PEOPLE: DurableObjectNamespace<PersonActor>
  WORKSPACES: DurableObjectNamespace<WorkspaceActor>
}
export class Sessions extends SessionDirectory<Actors> {
  protected targets() {
    return { person: this.env.PEOPLE, workspace: this.env.WORKSPACES }
  }
}
type Env = Actors & {
  DB: D1Database
  AUTH_SECRET: string
  SYNC_SECRET: string
  SESSIONS: DurableObjectNamespace<Sessions>
}
export const access = (env: Env) =>
  betterAuthSync({
    database: env.DB,
    sessions: env.SESSIONS,
    issuer: 'workspace',
    secret: env.SYNC_SECRET,
    profile: (event) => env.PEOPLE.getByName(event.identity).profile(event),
    onError: (_, revision) => console.warn('Profile or session delivery queued for retry', revision),
  })

export const auth = (env: Env, baseURL: string, validateSchema = false) =>
  betterAuth({
    baseURL,
    database: env.DB,
    // Validate the migrated D1 schema in the integration test before
    // deploying. Avoid introspecting every table on every Worker request.
    advanced: { database: { validateSchema, joins: true } },
    databaseHooks: access(env).databaseHooks,
    secret: env.AUTH_SECRET,
    emailAndPassword: { enabled: true },
    plugins: [bearer()],
  })
