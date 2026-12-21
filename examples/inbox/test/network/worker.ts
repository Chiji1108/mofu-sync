// The temporary performance fixture. No provider session, test control or
// benchmark endpoint is public. Sync requires a real short-lived credential.
import { instrument } from '../../../../packages/better-auth/test/count.ts'
import { sync } from '../../actors.ts'
import { access, auth, type Env } from '../../auth.ts'
import app from '../../worker.ts'
export { User, Group, Sessions } from '../../worker.ts'

type Fixture = Env & { PROBE: string }

export default {
  async fetch(request, env, context) {
    const { origin, pathname } = new URL(request.url)
    const measuring = request.headers.get('x-mofu-probe') === env.PROBE && !!env.PROBE
    if (!measuring && !pathname.startsWith('/sync/')) return new Response(null, { status: 404 })
    if (pathname === '/ready') return new Response(null, { status: 204 })
    if (pathname === '/enroll') {
      const session = await auth(env, origin).api.getSession({ headers: request.headers })
      if (!session) return new Response(null, { status: 401 })
      await env.GROUPS.getByName('coffee').join(session.user.id)
      return new Response(null, { status: 204 })
    }
    if (pathname === '/drain') return Response.json(await access(env).drain())
    if (!measuring || pathname.startsWith('/api/auth/')) return app.fetch(request, env, context)

    let count = 0
    const measured = {
      ...env,
      DB: instrument(env.DB, (n) => {
        count += n
      }),
    }
    const response = pathname.startsWith('/fresh/')
      ? await sync(request, measured, async (req) => {
          const login = await auth(measured, origin).api.getSession({ headers: req.headers, query: { disableCookieCache: true } })
          return login ? { identity: login.user.id } : null
        })
      : await app.fetch(request, measured, context)
    const result = new Response(response.body, response)
    result.headers.set('x-d1-statements', String(count))
    return result
  },
} satisfies ExportedHandler<Fixture>
