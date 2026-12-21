import { actor, routeSync, SyncActor } from '../src/index.ts'
import { room } from './generated.ts'
const app = room.definition

type Env = { ROOMS: DurableObjectNamespace<Room>; FILES: R2Bucket }

export class Room extends SyncActor<Env> {
  mofu = actor(this.ctx, room, {
    attachments: { bucket: this.env.FILES, maxBytes: 20 * 1024 ** 2 },
    connect: (identity) => (identity === 'eve' ? null : identity === 'rob' ? 'read' : 'write'),
    writes: { files: ({ identity, after }) => (after?.id.startsWith('private') ? { visibleTo: [identity] } : undefined) },
  })
  run(what: string): unknown {
    if (what === 'digest') return app.digest
    if (what === 'definition') return { format: app.format, digest: app.digest, manifest: app.manifest }
    if (what === 'destroy') return this.destroy()
    if (what === 'attachments')
      return this.ctx.storage.sql.exec('select id, state, name, upload from mofu_attachments order by id').toArray()
    if (what === 'released')
      return this.ctx.storage.sql
        .exec('select name from mofu_released')
        .toArray()
        .map((r) => r.name)
    // As if no row had referenced them for an hour, and they had been released thirty days ago.
    if (what === 'age') return void this.ctx.storage.sql.exec('update mofu_attachments set at = 0; update mofu_released set at = 0')
    if (what === 'alarm') return this.alarm()
    throw new Error(`there is no ${what}`)
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname.startsWith('/do/')) return Response.json((await env.ROOMS.getByName('one').run(url.pathname.slice(4))) ?? null)
    if (url.pathname === '/objects')
      return Response.json((await env.FILES.list()).objects.map((o) => ({ key: o.key, size: o.size })))
    return routeSync(request, { actors: { room: env.ROOMS }, identity: url.searchParams.get('as'), bucket: env.FILES })
  },
} satisfies ExportedHandler<Env>
