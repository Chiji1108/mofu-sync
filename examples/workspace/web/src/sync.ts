import { syncToken } from '@mofu-sync/orm'
import { opfs } from '@mofu-sync/opfs'
import { sqlocal } from '@mofu-sync/sqlocal'
import { client } from './storage.ts'
import { me } from './session.ts'
import { open } from './sync.gen.ts'

const token = syncToken({ endpoint: '/api/mofu/token', identity: me })
export const database = sqlocal(client)
export const db = await open({
  database,
  identity: me,
  server: location.origin + '/sync',
  token,
  realtime: true, // Presence and typing indicators in this example.
  attachments: opfs({ directory: 'files-' + me, maxBytes: 1024 ** 3 }),
})
export const sync = db.sync!

export function closeAccount() {
  db.close()
  token.invalidate()
}
