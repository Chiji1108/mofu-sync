import { actor, credentials, reject, routeSync, SyncActor } from '@mofu-sync/durable-objects/orm'
import { notebook } from './generated/server.ts'

type Env = { NOTEBOOKS: DurableObjectNamespace<Notebook>; DEMO_TOKEN: string }

export class Notebook extends SyncActor<Env> {
  protected mofu = actor(this.ctx, notebook, {
    connect: (identity) => (identity === 'demo' ? 'write' : null),
    writes: {
      notes: ({ after }) => {
        if (after && !after.title.trim()) return reject('Give this note a title')
      },
      comments: 'anyone',
      reactions: 'anyone',
    },
  })
}

export default {
  fetch(request, env) {
    if (!new URL(request.url).pathname.startsWith('/sync/')) return new Response(null, { status: 404 })
    // This example has one private account. In an app use your session verifier.
    const bearer = credentials(request).get('authorization')
    const identity = env.DEMO_TOKEN && bearer === `Bearer ${env.DEMO_TOKEN}` ? 'demo' : null
    return routeSync(request, { actors: { notebook: env.NOTEBOOKS }, identity })
  },
} satisfies ExportedHandler<Env>
