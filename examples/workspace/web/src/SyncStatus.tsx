import type { Status } from '@mofu-sync/client'
import { Badge } from '@/components/ui/badge'
import { useStatus, useWorkspace } from './workspace.ts'

const words: Record<Status, string> = {
  offline: 'Offline. Your changes are kept and sent later.',
  syncing: 'Syncing…',
  synced: 'Up to date',
  incompatible: 'This version cannot sync just now. Update the app if you can.',
  clientUnconfirmed: 'This database was restored or copied, and has stopped syncing.',
  unauthenticated: 'Sign in again to sync. Your changes are kept.',
  refused: 'You no longer have access to this workspace',
  ended: 'This workspace was deleted',
}

export function SyncStatus() {
  const { actor } = useWorkspace()
  const status = useStatus(actor)
  return (
    <Badge role="status" variant={status === 'synced' ? 'secondary' : 'outline'} className="self-start">
      {words[status]}
    </Badge>
  )
}
