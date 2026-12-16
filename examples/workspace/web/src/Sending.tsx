import type { Status } from '@mofu-sync/client'

/**
 * Where a message of this device's has got to. Nothing is kept for this:
 * `pending` is true until the server answers, and `arrival` is null until
 * the server has the message.
 */
export function Sending({ pending, arrival, status }: { pending: boolean; arrival: number | null; status: Status }) {
  if (!pending) return null
  const connected = status === 'syncing' || status === 'synced'
  const what = arrival === null ? 'Sending…' : 'Saving the edit…'
  return <small className="text-muted-foreground">{connected ? what : 'Waiting for a connection'}</small>
}
