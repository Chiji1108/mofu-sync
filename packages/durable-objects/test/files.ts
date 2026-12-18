import { attachment, define, synced } from '@mofu-sync/drizzle'
import type { Reference } from '@mofu-sync/definition'
import { sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { mofu, routeSync, SyncActor } from '../src/index.ts'

// An app with files, written as an app's is. Its Worker has no sign-in: who asks is in the address.

const files = synced(sqliteTable('files', { id: text().primaryKey(), file: text({ mode: 'json' }).$type<Reference>().notNull() }), { columnStrategies: { file: attachment() } })
export const app = define('room', { files })

type Env = { ROOMS: DurableObjectNamespace<Room>; FILES: R2Bucket }

export class Room extends SyncActor<Env> {
  mofu = mofu(this.ctx, {
    definition: app,
    attachments: { bucket: this.env.FILES, maxBytes: 20 * 1024 ** 2 },
    migrate: async () => void this.ctx.storage.sql.exec('create table if not exists files (id text primary key not null, file text not null)'),
    connect: (identity) => (identity === 'eve' ? null : identity === 'rob' ? 'read' : 'write'),
    write: { files: ({ identity, after }) => (after?.id.startsWith('private') ? { visibleTo: [identity] } : undefined) },
  })
  run(what: string): unknown {
    if (what === 'digest') return app.digest
    if (what === 'definition') return { format: app.format, digest: app.digest, manifest: app.manifest }
    if (what === 'destroy') return this.destroy()
    if (what === 'attachments') return this.ctx.storage.sql.exec('select id, state, name, upload from mofu_attachments order by id').toArray()
    if (what === 'released') return this.ctx.storage.sql.exec('select name from mofu_released').toArray().map((r) => r.name)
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
    if (url.pathname === '/objects') return Response.json((await env.FILES.list()).objects.map((o) => ({ key: o.key, size: o.size })))
    return routeSync(request, { actors: { room: env.ROOMS }, identity: url.searchParams.get('as'), bucket: env.FILES })
  },
} satisfies ExportedHandler<Env>
