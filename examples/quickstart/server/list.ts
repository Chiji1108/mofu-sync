import { mofu, SyncActor } from '@mofu-sync/durable-objects'
import { migrate } from 'drizzle-orm/durable-sqlite/migrator'
import migrations from './drizzle/migrations.js'
import { list } from './sync.ts'

// One list is one Durable Object: its rows, the order they arrived in, and whoever is connected.
export class ListActor extends SyncActor {
  mofu = mofu(this.ctx, {
    definition: list,
    migrate: (db) => migrate(db, migrations),
    // Who may connect, and who may write each table. Here anyone may, as there is no sign-in.
    connect: () => 'write',
    write: { todos: 'anyone' },
  })
}
