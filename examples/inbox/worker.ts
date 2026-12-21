import { sync } from './actors.ts'
import { access, auth, type Env } from './auth.ts'
export { Sessions } from './auth.ts'
export { User, Group } from './actors.ts'

export default {
  async fetch(request, env, ctx) {
    const { origin, pathname } = new URL(request.url)
    const sessions = access(env)
    if (pathname.startsWith('/api/auth/')) {
      const response = await auth(env, origin).handler(request)
      if (request.method === 'POST') ctx.waitUntil(sessions.drain())
      return response
    }
    if (pathname === '/api/mofu/token') return sessions.issue(request, auth(env, origin))
    if (pathname.startsWith('/sync/')) return sync(request, env, sessions.authenticate)

    // The body contains only the message id. Derive the member from the
    // verified credential and check membership inside the group.
    const read = /^\/groups\/([^/]+)\/read$/.exec(pathname)
    if (read && request.method === 'POST') {
      let id: string
      try {
        id = decodeURIComponent(read[1]!)
      } catch {
        return new Response(null, { status: 400 })
      }
      if (id.includes('\0')) return new Response(null, { status: 400 })
      const who = await sessions.authenticate(request, { kind: 'group', id, socket: false })
      if (!who) return new Response(null, { status: 401 })
      const body = await request.json<{ message?: unknown }>().catch(() => null)
      if (typeof body?.message !== 'string' || !body.message) return new Response(null, { status: 400 })
      const accepted = await env.GROUPS.getByName(id).markRead(who.identity, body.message)
      return new Response(null, { status: accepted ? 204 : 404 })
    }
    return new Response(null, { status: 404 })
  },
  async scheduled(_event, env) {
    // Navigation away from a page or a dropped response cannot discard
    // the profile or revocation event committed with the D1 mutation.
    await access(env).drain()
  },
} satisfies ExportedHandler<Env>
