import { identityOf } from '@mofu-sync/better-auth'
import { toActor } from '@mofu-sync/durable-objects'
import { attachments } from '@mofu-sync/r2'
import { Hono } from 'hono'
import { createMiddleware } from 'hono/factory'
import { auth } from './auth.ts'
import { searchByMeaning, type MeaningIndex } from './meaning.ts'
import type { PersonActor } from './person.ts'
import { search } from './search.ts'
import type { WorkspaceActor } from './workspace.ts'
import { askWorkspaces, makeWorkspace } from './workspaces.ts'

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

// A browser sends this site's cookie whichever page asks, and lets any page
// open a socket. So what comes from a page must come from one of this site's.
// A native client says no origin, and sends no cookie.
app.use(async (c, next) => {
  const origin = c.req.header('origin')
  if (origin && origin !== new URL(c.req.url).origin) return c.body(null, 403)
  await next()
})

// Who is asking is their user id, and to Mofu it is only a string. Null where nobody is signed in.
app.use(async (c, next) => {
  c.set('identity', await identityOf(auth(c.env), c.req.raw))
  await next()
})

// A device is sent on whoever asks: where nobody is signed in, Mofu tells it so.
// A device's socket to a workspace: /sync/workspaces/3f9c… is for the sync
// actor named workspaces/3f9c…. The request goes on to it, with who is asking.
// Its files are under the same address, and their bytes stop here.
app.all('/sync/workspaces/:id/*', (c) =>
  toActor(c.req.raw, {
    actors: c.env.WORKSPACES,
    name: `workspaces/${c.req.param('id')}`,
    identity: c.get('identity'),
    files: attachments({ bucket: c.env.FILES }),
  }),
)

// A person's own sync actor.
app.all('/sync/people/:id', (c) =>
  toActor(c.req.raw, {
    actors: c.env.PEOPLE,
    name: `people/${c.req.param('id')}`,
    identity: c.get('identity'),
  }),
)

// Everything else is for someone signed in.
const signedIn = createMiddleware<{ Bindings: Env; Variables: { identity: string } }>(async (c, next) => {
  if (!c.get('identity')) return c.body(null, 401)
  await next()
})

// A workspace is made: a name no one can guess, and whoever asked as its owner.
app.post('/workspaces', signedIn, async (c) => c.json({ name: await makeWorkspace(c.env, c.get('identity')) }))

// Who is in a workspace. The actor says whether whoever asks may.
app.on(['PUT', 'DELETE'], '/workspaces/:id/members/:user', signedIn, async (c) => {
  const workspace = c.env.WORKSPACES.getByName(`workspaces/${c.req.param('id')}`)
  const [by, user] = [c.get('identity'), c.req.param('user')]
  const done = await (c.req.method === 'PUT' ? workspace.invite(by, user) : workspace.remove(by, user))
  return c.body(null, done ? 204 : 403)
})

// How many messages of each channel the person has not read. The rows are counted where all of them are.
app.get('/workspaces/:id/unread', signedIn, async (c) => {
  const unread = await c.env.WORKSPACES.getByName(`workspaces/${c.req.param('id')}`).unreadIn(c.get('identity'))
  return unread ? c.json(unread) : c.body(null, 403)
})

// Messages of one workspace, from the workspace itself.
app.get('/workspaces/:id/search', signedIn, async (c) => {
  const found = await c.env.WORKSPACES.getByName(`workspaces/${c.req.param('id')}`).search(c.get('identity'), c.req.query('q') ?? '')
  return found ? c.json(found) : c.body(null, 403)
})

// Messages of every workspace the person is in, from the projection.
app.get('/search', signedIn, async (c) => c.json(await search(c.env.SEARCH, c.get('identity'), c.req.query('q') ?? '')))

// The same, by what is meant.
app.get('/search/meaning', signedIn, async (c) => c.json(await searchByMeaning(c.env, c.get('identity'), c.req.query('q') ?? '')))

export default {
  fetch: app.fetch,
  // On a timer: what is still to be asked of a workspace, and messages the index has not heard of.
  async scheduled(_, env) {
    await Promise.all([askWorkspaces(env), env.MEANING_INDEX.getByName('messages').start()])
  },
} satisfies ExportedHandler<Env>
