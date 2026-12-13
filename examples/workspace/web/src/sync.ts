import { mofu, passedOn } from '@mofu-sync/client'
import { tables } from '@mofu-sync/drizzle'
import { opfs } from '@mofu-sync/opfs'
import { sqlocal } from '@mofu-sync/sqlocal'
import { token } from '@mofu-sync/better-auth'
import { yjs } from '@mofu-sync/yjs'
import { client } from './db.ts'
import type { Here, Moment } from './presence.ts'
import { authClient } from './session.ts'
import * as schema from './schema.ts'
import { person, workspace } from './sync.gen.ts'

// The app's database is already open and migrated (db.ts). Mofu is given
// it, and the definitions the server has, as `mofu generate` wrote them.
export const sync = await mofu({
  // The SQLite the app runs on, and the library its tables are declared in.
  database: sqlocal(client),
  // Each of this browser's tables has a column the server's does not: the
  // name of the sync actor a row belongs to.
  tables: tables(schema, [
    { definition: workspace, actor: 'workspace' },
    // Rows of the person's own sync actor, not of a workspace.
    { definition: person, actor: 'person' },
  ]),
  // The library for the format the notes are merged by.
  formats: [yjs()],
  // Where this browser keeps the bytes of photos, videos and documents: its own file system.
  attachments: { files: opfs(), maxBytes: 1024 ** 3 },
  // What is relayed and not stored: where each person is, and a moment to share.
  passedOn: passedOn<Here, Moment>(),
  server: 'https://workspace.example/sync',
  token: token(authClient),
})
