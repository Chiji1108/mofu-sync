import { opfs } from '@mofu-sync/opfs'
import { sqlocal } from '@mofu-sync/sqlocal'
import { defineTable, openDatabase, type Bundle } from '@mofu-sync/orm'
import { digest, type Definition } from '@mofu-sync/definition'
import { RichText } from '@mofu-sync/rich-text'
import { client } from '../../src/storage.ts'
import { schema, tables, workspace, person } from '../../src/sync.gen.ts'
import { me } from './session.ts'

// Simulate a build without votes. It is rejected by contract negotiation.
function previous() {
  const { manifest }: Definition = workspace
  const was = { ...manifest, tables: manifest.tables.map((t) => ({ ...t, columns: t.columns.filter((c) => c.name !== 'votes') })) }
  const before: Bundle = {
    ...schema,
    definitions: [{ format: 1, digest: digest(was), manifest: was }, person],
    schema: {
      ...schema.schema,
      tables: schema.schema.tables.map((t) => ({ ...t, columns: t.columns.filter((c) => c.name !== 'votes') })),
    },
  }
  const tasks = defineTable(before, 'tasks', { notes: RichText })
  return { bundle: before, tables: { ...tables, tasks } as unknown as typeof tables }
}

const build = sessionStorage.getItem('build') === 'old' ? previous() : { bundle: schema, tables }
export const database = sqlocal(client)
export const db = await openDatabase(build.bundle, build.tables, {
  database,
  identity: me,
  realtime: true,
  server: location.origin + '/sync',
  attachments: opfs({ directory: 'files-' + new URLSearchParams(location.search).get('device'), maxBytes: 1024 ** 3 }),
})
export const sync = db.sync!
export const closeAccount = () => db.close()
Object.assign(window, { sync, sqlite: client })
