import { routeSync } from '@mofu-sync/durable-objects'
import { Hono } from 'hono'
import { createMiddleware } from 'hono/factory'
import { auth } from './auth.ts'
import { searchByMeaning, type MeaningIndex } from './meaning.ts'
import type { PersonActor } from './person.ts'
import { search } from './search.ts'
import type { WorkspaceActor } from './workspace.ts'
import { makeWorkspace } from './workspaces.ts'

export { MeaningIndex } from './meaning.ts'
export { PersonActor } from './person.ts'
export { WorkspaceActor } from './workspace.ts'

type Env = {
  WORKSPACES: DurableObjectNamespace<WorkspaceActor>
  PEOPLE: DurableObjectNamespace<PersonActor>
  DB: D1Database // the app's own: who signs in, and the list of workspaces
  AUTH_SECRET: string
  SEARCH: D1Database
  FILES: R2Bucket
  AI: Ai
  MEANING: Vectorize
  MEANING_INDEX: DurableObjectNamespace<MeaningIndex>
}

const app = new Hono<{ Bindings: Env; Variables: { identity: string | null } }>()

// Signing up, in and out: Better Auth's own routes.
app.on(['GET', 'POST'], '/api/auth/*', (c) => auth(c.env).handler(c.req.raw))

// Who is asking is their user id, and to Mofu it is only a string. Null where nobody is signed in.
app.use(async (c, next) => {
  c.set('identity', (await auth(c.env).api.getSession({ headers: c.req.raw.headers }))?.user.id ?? null)
  await next()
})

// A device's socket, and its files: /sync/workspace/3f9c… is the workspace 3f9c….
app.all('/sync/*', (c) =>
  routeSync(c.req.raw, {
    actors: { workspace: c.env.WORKSPACES, person: c.env.PEOPLE },
    identity: c.get('identity'),
    bucket: c.env.FILES,
  }),
)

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

// How many messages of each channel the person has not read. The rows are counted where all of them are.
app.get('/workspaces/:id/unread', signedIn, async (c) => {
  const unread = await c.env.WORKSPACES.getByName(c.req.param('id')).unreadIn(c.get('identity'))
  return unread ? c.json(unread) : c.body(null, 403)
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
    await env.MEANING_INDEX.getByName('messages').start()
  },
} satisfies ExportedHandler<Env>
