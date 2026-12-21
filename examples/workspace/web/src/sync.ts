import { syncToken } from '@mofu-sync/orm'
import { opfs } from '@mofu-sync/opfs'
import { file } from './storage.ts'
import { me } from './session.ts'
import { open } from './sync.gen.ts'

const token = syncToken({ endpoint: '/api/mofu/token', identity: me })
export const db = await open({
  file,
  identity: me,
  server: location.origin + '/sync',
  token,
  realtime: true, // Presence and typing indicators in this example.
  attachments: opfs({ directory: 'files-' + me, maxBytes: 1024 ** 3 }),
})
export const sync = db.sync

export function closeAccount() {
  db.close()
  token.invalidate()
}
