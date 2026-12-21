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
  fetch(request: Parameters<typeof worker.fetch>[0], env: Env) {
    const { pathname } = new URL(request.url)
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
