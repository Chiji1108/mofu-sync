// This entry point and the fixed credentials below exist only inside
// ephemeral workerd processes listening on loopback.
import worker from '../../examples/notes/worker.ts'
import { SessionDirectory, syncTokens } from '../../packages/auth/src/index.ts'
import { routeSync } from '../../packages/durable-objects/src/index.ts'
export { Notebook } from '../../examples/notes/worker.ts'

type Env = Parameters<typeof worker.fetch>[1] & { SESSIONS: DurableObjectNamespace<Sessions> }
export class Sessions extends SessionDirectory<Env> {
  protected targets() {
    return { notebook: this.env.NOTEBOOKS }
  }
}
export default {
  async fetch(request: Parameters<typeof worker.fetch>[0], env: Env) {
    const { pathname } = new URL(request.url)
    // The local test client chooses each fault when it refreshes credentials.
    // Drop a real actor response only after consuming its committed result.
    if (pathname.startsWith('/sync/retry/')) {
      const token = request.headers.get('authorization')
      if (token === 'Bearer transient')
        return new Response('private details', { status: 500, headers: { 'CF-Ray': '0123456789abcdef-NRT' } })
      if (token === 'Bearer short-delay')
        return new Response(null, { status: 503, headers: { 'Retry-After': '1' } })
      if (token === 'Bearer wait')
        return new Response(null, { status: 503, headers: { 'Retry-After': '120', 'CF-Ray': 'invalid' } })
      if (token === 'Bearer lose-reply') {
        const reply = await worker.fetch(request, { ...env, DEMO_TOKEN: 'lose-reply' })
        if (reply.status !== 200) return reply
        await reply.arrayBuffer()
        return new Response(null, { status: 503 })
      }
    }
    if (pathname.startsWith('/protected/') || pathname === '/credential') {
      const tokens = syncTokens({
        secret: 'localhost-only-test-credential-secret',
        issuer: 'local-test',
        lifetimeSeconds: 4,
        sessions: env.SESSIONS,
      })
      if (pathname === '/credential')
        return tokens.issue(request, async (req) =>
          req.headers.get('authorization') === 'Bearer local-login'
            ? { identity: 'demo', session: { id: 'demo-login', expiresAt: Date.now() + 60_000 } }
            : null,
        )
      return routeSync(request, { actors: { notebook: env.NOTEBOOKS }, authenticate: tokens.authenticate })
    }
    return worker.fetch(request, { ...env, DEMO_TOKEN: 'local-test' })
  },
}
