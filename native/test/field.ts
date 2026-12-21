// Local workerd only. A deployed Worker must verify its own credentials.
import { credentials, routeSync } from '../../packages/durable-objects/src/orm.ts'
import { Space } from '../../examples/fieldbook/actor.ts'
export { Space }

export default {
  async fetch(request: Request, env: { SPACES: DurableObjectNamespace<Space> }) {
    const path = new URL(request.url).pathname
    if (path.startsWith('/prepare/')) {
      const room = env.SPACES.getByName(decodeURIComponent(path.slice('/prepare/'.length)))
      await room.provision('coffee', 10)
      await room.allocate('coffee', 'phone', 4, 'grant-phone')
      await room.allocate('coffee', 'tablet', 3, 'grant-tablet')
      await room.allocate('coffee', 'desktop', 3, 'grant-desktop')
      return new Response('ok')
    }
    const token = credentials(request).get('authorization')?.slice(7)
    const valid = token && ['phone', 'tablet', 'desktop', 'reader'].includes(token)
    return routeSync(request, {
      actors: { space: env.SPACES },
      identity: valid ? 'demo' : null,
      installation: valid && token !== 'reader' ? token : undefined,
    })
  },
}
