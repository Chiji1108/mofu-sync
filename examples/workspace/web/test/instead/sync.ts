import { digest, type Definition } from '@mofu-sync/definition'
import { mofu } from '@mofu-sync/client'
import { opfs } from '@mofu-sync/opfs'
import { sqlocal } from '@mofu-sync/sqlocal'
import { yjs } from '@mofu-sync/yjs'
import { sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { task } from '../../../shared/columns.ts'
import { client, migrate } from '../../src/db.ts'
import * as schema from '../../src/schema.ts'
import { person, workspace } from '../../src/sync.gen.ts'
import { me } from './session.ts'

// What `src/sync.ts` says, for a build of the app that a test picks, and with the files of each device apart: here the devices of
// one person are in one browser.
const now = { schema, definition: workspace }

// The app as it was before tasks had votes. The server does not take that one.
const before = (): typeof now => {
  const { votes, ...columns } = task
  const { manifest }: Definition = workspace
  const was = { ...manifest, tables: manifest.tables.map((t) => ({ ...t, columns: t.columns.filter((c) => c.name !== 'votes') })) }
  return {
    schema: { ...schema, tasks: sqliteTable('tasks', { workspace: text().notNull(), ...columns }) },
    definition: { format: 1, digest: digest(was), manifest: was },
  } as unknown as typeof now
}

const build = sessionStorage.getItem('build') === 'old' ? before() : now
export const sync = await mofu({
  database: sqlocal(client),
  migrate,
  identity: me,
  schema: build.schema,
  definitions: [build.definition, person],
  server: `${location.origin}/sync`, // the page's own server
  formats: [yjs()],
  attachments: opfs({ directory: `files-${new URLSearchParams(location.search).get('device')}`, maxBytes: 1024 ** 3 }),
})
Object.assign(window, { sync, sqlite: client })
