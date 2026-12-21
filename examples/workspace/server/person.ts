import { actor, SyncActor } from '@mofu-sync/durable-objects'
import type { ProfileChange } from '@mofu-sync/better-auth'
import { person, profiles } from './schema.ts'
import { assigned } from './sync.ts'
import type { WorkspaceActor } from './workspace.ts'

// A person's own sync actor, named by their user id: what is theirs, across every workspace.

type Env = { WORKSPACES: DurableObjectNamespace<WorkspaceActor> }

export class PersonActor extends SyncActor<Env> {
  mofu = actor(this.ctx, person, {
    connect: (identity) => (identity === this.ctx.id.name ? 'read' : null),
    writes: { profiles: 'server', my_tasks: 'server' },
    // The tasks that are this person's, as each workspace has them.
    copies: [assigned.with(this.env.WORKSPACES)],
  })

  // Only internal RPC is exposed. Acknowledgement loss may deliver the
  // same change again. An older revision cannot restore a deleted profile.
  profile(event: ProfileChange) {
    const { identity: id, revision, profile } = event
    if (id !== this.ctx.id.name) throw new Error('Wrong profile recipient')
    return this.mofu.receive('accounts', revision, () => {
      const existing = this.mofu.db.from(profiles).where({ id }).first()
      if (profile) {
        if (existing) this.mofu.update(profiles, { id }, profile)
        else this.mofu.insert(profiles, { id, ...profile })
      } else if (existing) this.mofu.delete(profiles, { id })
    })
  }
}
