import { SessionDirectory } from '@mofu-sync/auth'
import { betterAuthSync } from '@mofu-sync/better-auth'
import { betterAuth } from 'better-auth'
import { bearer } from 'better-auth/plugins'
import type { Group, User } from './actors.ts'

type Targets = { GROUPS: DurableObjectNamespace<Group>; USERS: DurableObjectNamespace<User> }
export type Env = Targets & {
  DB: D1Database
  ISSUER: string
  AUTH_SECRET: string
  SYNC_SECRET: string
  SESSIONS: DurableObjectNamespace<Sessions>
}

export class Sessions extends SessionDirectory<Targets> {
  protected targets() {
    return { group: this.env.GROUPS, user: this.env.USERS }
  }
}

export function access(env: Env) {
  return betterAuthSync({
    database: env.DB,
    sessions: env.SESSIONS,
    issuer: env.ISSUER,
    secret: env.SYNC_SECRET,
    profile: (event) => env.USERS.getByName(event.identity).profile(event),
  })
}

export function auth(env: Env, baseURL: string) {
  return betterAuth({
    baseURL,
    database: env.DB,
    secret: env.AUTH_SECRET,
    databaseHooks: access(env).databaseHooks,
    advanced: { database: { validateSchema: false, joins: true } },
    emailAndPassword: { enabled: true },
    plugins: [bearer()],
  })
}
