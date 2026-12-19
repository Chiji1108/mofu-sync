import type { Connection } from '@mofu-sync/client'

/**
 * Where a message of this device's has got to. Nothing is kept for this:
 * `pending` is true until the server answers, and `arrival` is null until
 * the server has the message.
 */
export function Sending({ pending, arrival, connection }: { pending: boolean; arrival: number | null; connection: Connection }) {
  if (!pending) return null
  const online = connection === 'syncing' || connection === 'synced'
  const what = arrival === null ? 'Sending…' : 'Saving the edit…'
  return <small className="text-muted-foreground">{online ? what : 'Waiting for a connection'}</small>
}
