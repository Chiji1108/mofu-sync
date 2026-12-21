import { actor, resolve, SyncActor } from '@mofu-sync/durable-objects'
import { person } from './schema.ts'

export class PersonActor extends SyncActor {
  mofu = actor(this.ctx, person, {
    connect: (identity) => (identity === this.ctx.id.name ? 'write' : null),
    writes: { lists: 'anyone', todos: 'anyone' },
    resolutions: { todos: { done: resolve.any() } },
  })
}
