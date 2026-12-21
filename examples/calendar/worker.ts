import { actor, credentials, reject, routeSync, SyncActor } from '@mofu-sync/durable-objects/orm'
import { account } from './generated/server.ts'

type Env = { ACCOUNTS: DurableObjectNamespace<Account>; DEMO_TOKEN: string }

export class Account extends SyncActor<Env> {
  protected mofu = actor(this.ctx, account, {
    connect: (identity) => (identity === this.ctx.id.name ? 'write' : null),
    writes: {
      patterns: 'anyone',
      patternOrder: 'anyone',
      days: 'anyone',
      coworkers: 'anyone',
      assignments: 'anyone',
      repeats: ({ after }) => {
        if (after && after.intervalDays < 1) return reject('Repeat intervals must be positive')
      },
    },
  })
}

export default {
  fetch(request, env) {
    // One test account. Use your own session verifier or the Better Auth adapter in an app.
    const identity = env.DEMO_TOKEN && credentials(request).get('authorization') === 'Bearer ' + env.DEMO_TOKEN ? 'demo' : null
    return routeSync(request, { actors: { account: env.ACCOUNTS }, identity })
  },
} satisfies ExportedHandler<Env>
