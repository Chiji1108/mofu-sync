import { identityOf } from '@mofu-sync/better-auth'
import { toActor } from '@mofu-sync/durable-objects'
import { attachments } from '@mofu-sync/r2'
import { Hono } from 'hono'
import { auth } from './auth.ts'
import type { PersonActor } from './person.ts'
import { search } from './search.ts'
import type { WorkspaceActor } from './workspace.ts'

export { PersonActor } from './person.ts'
export { WorkspaceActor } from './workspace.ts'

type Env = {
  WORKSPACES: DurableObjectNamespace<WorkspaceActor>
  PEOPLE: DurableObjectNamespace<PersonActor>
  AUTH: D1Database
  AUTH_SECRET: string
  SEARCH: D1Database
  FILES: R2Bucket
}

const app = new Hono<{ Bindings: Env; Variables: { identity: string } }>()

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

// Everything else is for someone signed in. Who they are is their user id,
// and to Mofu it is only a string.
app.use(async (c, next) => {
  const identity = await identityOf(auth(c.env), c.req.raw)
  if (!identity) return c.body(null, 401)
  c.set('identity', identity)
  await next()
})

// A workspace is made: a name no one can guess, and whoever asked as its owner.
app.post('/workspaces', async (c) => {
  const name = `workspaces/${crypto.randomUUID()}`
  await c.env.WORKSPACES.getByName(name).create(c.get('identity'))
  return c.json({ name })
})

// How many messages of each channel the person has not read. The rows are counted where all of them are.
app.get('/workspaces/:id/unread', async (c) => {
  const unread = await c.env.WORKSPACES.getByName(`workspaces/${c.req.param('id')}`).unreadIn(c.get('identity'))
  return unread ? c.json(unread) : c.body(null, 403)
})

// Messages of every workspace the person is in, from the projection.
app.get('/search', async (c) => c.json(await search(c.env.SEARCH, c.get('identity'), c.req.query('q') ?? '')))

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

export default app
