import type { Definition } from '@mofu-sync/definition'
import { sqlocal } from '@mofu-sync/sqlocal'
import { client, migrate } from '../../src/db.ts'
import { workspace } from '../../src/sync.gen.ts'
import { mofu } from './client.ts'
import { me } from './session.ts'

let socket: WebSocket | undefined
let offline = false
let late = 0
/** The device's network, as the system would take it away, or a slow one: what is sent leaves so much later. */
const network = (on: boolean, ms = 0) => {
  offline = !on
  late = ms
  if (on) window.dispatchEvent(new Event('online'))
  else {
    socket?.close()
    // At once, and not when the other end has answered.
    socket?.dispatchEvent(new CloseEvent('close'))
  }
}

// The app as it was before tasks had votes, where the test says so. The server does not take that one.
const { manifest } = workspace as Definition
const before = { ...manifest, tables: manifest.tables.map((t) => ({ ...t, columns: t.columns.filter((c) => c.name !== 'votes') })) }
const build: Definition = sessionStorage.getItem('build') === 'old' ? { ...workspace, manifest: before } : workspace

// What `src/sync.ts` makes, of the client that is built.
export const sync = await mofu({ database: sqlocal(client), migrate, identity: me, definitions: [build], server: `ws://${location.host}/server/sync` }, {
  socket: (url) => {
    if (offline) throw new Error('no network')
    const ws = new WebSocket(`${url}?as=${me}`)
    const send = ws.send.bind(ws)
    ws.send = (message) => void setTimeout(() => ws.readyState === ws.OPEN && send(message), late)
    return (socket = ws)
  },
})
Object.assign(window, { sync, sqlite: client, network })
