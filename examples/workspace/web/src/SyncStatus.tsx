import type { Status } from '@mofu-sync/client'
import { useEffect, useState } from 'react'
import { workspace } from './workspace.ts'

const words: Record<Status, string> = {
  offline: 'Offline. Your changes are kept and sent later.',
  syncing: 'Syncing…',
  synced: 'Up to date',
  'update-needed': 'Update the app to keep syncing',
  refused: 'You no longer have access to this workspace',
}

export function SyncStatus() {
  const [status, setStatus] = useState<Status>('offline')
  useEffect(() => workspace.status(setStatus), [])
  return <p role="status">{words[status]}</p>
}
