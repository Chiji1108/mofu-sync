import type { Status } from '@mofu-sync/client'
import { useEffect, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { useWorkspace } from './workspace.ts'

const words: Record<Status, string> = {
  offline: 'Offline. Your changes are kept and sent later.',
  syncing: 'Syncing…',
  synced: 'Up to date',
  incompatible: 'This version cannot sync just now. Update the app if you can.',
  clientUnconfirmed: 'This database was restored or copied, and has stopped syncing.',
  refused: 'You no longer have access to this workspace',
}

export function SyncStatus() {
  const { actor } = useWorkspace()
  const [status, setStatus] = useState<Status>('offline')
  useEffect(() => actor.status(setStatus), [actor])
  return (
    <Badge role="status" variant={status === 'synced' ? 'secondary' : 'outline'} className="self-start">
      {words[status]}
    </Badge>
  )
}
