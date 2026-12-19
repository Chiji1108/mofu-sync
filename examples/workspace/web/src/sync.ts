import { mofu } from '@mofu-sync/client'
import { opfs } from '@mofu-sync/opfs'
import { sqlocal } from '@mofu-sync/sqlocal'
import { yjs } from '@mofu-sync/yjs'
import { client, migrate } from './db.ts'
import * as schema from './schema.ts'
import { me } from './session.ts'
import { person, workspace } from './sync.gen.ts'

export const sync = await mofu({
  database: sqlocal(client),
  migrate,
  identity: me,
  schema,
  definitions: [workspace, person],
  server: `${location.origin}/sync`, // the page's own server
  formats: [yjs()],
  attachments: opfs({ directory: `files-${me}`, maxBytes: 1024 ** 3 }),
})
