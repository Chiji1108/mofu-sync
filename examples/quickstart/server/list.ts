import { actor, SyncActor } from '@mofu-sync/durable-objects'
import { list } from './schema.ts'

// This local demo has one shared list. Use your own authorization rule
// before publishing an application with private data.
export class ListActor extends SyncActor {
  mofu = actor(this.ctx, list, {
    connect: () => 'write',
    writes: { todos: 'anyone' },
  })
}
