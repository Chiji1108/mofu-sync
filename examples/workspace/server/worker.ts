import { credentials, routeSync } from '@mofu-sync/durable-objects'
import { Hono } from 'hono'
import { createMiddleware } from 'hono/factory'
import { auth, access, type Sessions } from './auth.ts'
export { Sessions } from './auth.ts'
import { searchByMeaning, type MeaningIndex } from './meaning.ts'
import type { PersonActor } from './person.ts'
import { search } from './search.ts'
import type { WorkspaceActor } from './workspace.ts'
import { makeWorkspace } from './workspaces.ts'

export { MeaningIndex } from './meaning.ts'
export { PersonActor } from './person.ts'
export { WorkspaceActor } from './workspace.ts'

export type Env = {
  WORKSPACES: DurableObjectNamespace<WorkspaceActor>
  PEOPLE: DurableObjectNamespace<PersonActor>
  DB: D1Database // the app's own: who signs in, and the list of workspaces
  AUTH_SECRET: string
  SYNC_SECRET: string
  SESSIONS: DurableObjectNamespace<Sessions>
  SEARCH: D1Database
  FILES: R2Bucket
  AI: Ai
  MEANING: Vectorize
  MEANING_INDEX: DurableObjectNamespace<MeaningIndex>
}

const app = new Hono<{ Bindings: Env; Variables: { identity: string | null } }>()

// The signed session stays with the issuer. Sync requests use a separate,
// short-lived credential checked against the user's session directory.
app.on(['GET', 'POST'], '/api/auth/*', async (c) => {
  const response = await auth(c.env, new URL(c.req.url).origin).handler(c.req.raw)
  if (c.req.method === 'POST') c.executionCtx.waitUntil(access(c.env).drain())
  return response
})
app.post('/api/mofu/token', (c) => access(c.env).issue(c.req.raw, auth(c.env, new URL(c.req.url).origin)))
app.all('/sync/*', (c) =>
  routeSync(c.req.raw, {
    actors: { workspace: c.env.WORKSPACES, person: c.env.PEOPLE },
    authenticate: access(c.env).authenticate,
    bucket: c.env.FILES,
  }),
)

// Application endpoints still use the app's own session and authorization.
app.use(async (c, next) => {
  const account = await auth(c.env, new URL(c.req.url).origin).api.getSession({ headers: credentials(c.req.raw) })
  c.set('identity', account?.user.id ?? null)
  await next()
})

// Everything else is for someone signed in.
const signedIn = createMiddleware<{ Bindings: Env; Variables: { identity: string } }>(async (c, next) => {
  if (!c.get('identity')) return c.body(null, 401)
  await next()
})

// A workspace is made: an id no one can guess, and whoever asked as its owner.
app.post('/workspaces', signedIn, async (c) => c.json({ id: await makeWorkspace(c.env, c.get('identity')) }))

// Who is in a workspace. The actor says whether whoever asks may.
app.on(['PUT', 'DELETE'], '/workspaces/:id/members/:user', signedIn, async (c) => {
  const workspace = c.env.WORKSPACES.getByName(c.req.param('id'))
  const [by, user] = [c.get('identity'), c.req.param('user')]
  const done = await (c.req.method === 'PUT' ? workspace.invite(by, user) : workspace.remove(by, user))
  return c.body(null, done ? 204 : 403)
})

// Messages of one workspace, from the workspace itself.
app.get('/workspaces/:id/search', signedIn, async (c) => {
  const found = await c.env.WORKSPACES.getByName(c.req.param('id')).search(c.get('identity'), c.req.query('q') ?? '')
  return found ? c.json(found) : c.body(null, 403)
})

// Messages of every workspace the person is in, from the projection.
app.get('/search', signedIn, async (c) => c.json(await search(c.env.SEARCH, c.get('identity'), c.req.query('q') ?? '')))

// The same, by what is meant.
app.get('/search/meaning', signedIn, async (c) => c.json(await searchByMeaning(c.env, c.get('identity'), c.req.query('q') ?? '')))

export default {
  fetch: app.fetch,
  // On a timer: messages the index has not heard of.
  async scheduled(_, env) {
    await access(env).drain()
    await env.MEANING_INDEX.getByName('messages').start()
  },
} satisfies ExportedHandler<Env>
