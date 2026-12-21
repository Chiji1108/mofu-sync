import { routeSync } from '@mofu-sync/durable-objects'
import type { ListActor } from './list.ts'

export { ListActor } from './list.ts'

// The Worker in front: it says who is asking, and Mofu forwards the request to the list's actor. An app with sign-in reads the
// identity from its session here. This one has none, and everybody is "guest".
export default {
  fetch: (request, env) => routeSync(request, { actors: { list: env.LISTS }, identity: 'guest' }),
} satisfies ExportedHandler<{ LISTS: DurableObjectNamespace<ListActor> }>
