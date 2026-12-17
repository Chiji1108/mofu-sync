import { migrate } from 'drizzle-orm/durable-sqlite/migrator'
import { mofu, SyncActor } from '@mofu-sync/durable-objects'
import migrations from './drizzle/migrations.js'
import { person } from './sync.ts'

// Named by the person's user id, and theirs alone.
export class PersonActor extends SyncActor {
  mofu = mofu(this.ctx, {
    definition: person,
    migrate: (db) => migrate(db, migrations),
    connect: (identity) => (identity === this.ctx.id.name ? 'write' : null),
    write: { lists: 'anyone', todos: 'anyone' },
  })
}
