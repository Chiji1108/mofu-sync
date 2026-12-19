import { migrate } from 'drizzle-orm/durable-sqlite/migrator'
import { mofu, SyncActor } from '@mofu-sync/durable-objects'
import migrations from './drizzle/person/migrations.js'
import { assigned, person } from './sync.ts'
import type { WorkspaceActor } from './workspace.ts'

// A person's own sync actor, named by their user id: what is theirs, across every workspace.

type Env = { WORKSPACES: DurableObjectNamespace<WorkspaceActor> }

export class PersonActor extends SyncActor<Env> {
  mofu = mofu(this.ctx, {
    definition: person,
    migrate: (db) => migrate(db, migrations),
    connect: (identity) => (identity === this.ctx.id.name ? 'read' : null),
    write: { myTasks: 'server' },
    // The tasks that are this person's, as each workspace has them.
    copies: [assigned.with(this.env.WORKSPACES)],
  })
}
