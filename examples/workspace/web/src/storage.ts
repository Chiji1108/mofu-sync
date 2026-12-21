import { SQLocal } from 'sqlocal'
import { me } from './session.ts'

// One file is one device of one person's. `?device=b` gives a tab a file of its own: two tabs stand for two devices.
const device = new URLSearchParams(location.search).get('device') ?? 'a'
const databasePath = `workspace-${me}-${device}.sqlite3`

// Each tab holds this from before it opens the file until it is gone. Who deletes the file (sign-out.ts) waits for all of them.
export const open = `open:${databasePath}`
export const letGo = await new Promise<() => void>(
  (held) => void navigator.locks.request(open, { mode: 'shared' }, () => new Promise<void>(held)),
)

export const client = new SQLocal({ databasePath, reactive: true })
