import type { Connection } from '@mofu-sync/client'
import { useLive } from '@mofu-sync/react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import { leave } from './leave.ts'
import { useWorkspace } from './workspace.ts'

const words: Record<Connection, string> = {
  connecting: 'Connecting…',
  offline: 'Offline. Your changes are kept and sent later.',
  syncing: 'Syncing…',
  synced: 'Up to date',
  incompatible: 'This version of the app cannot sync.',
  unauthenticated: 'Sign in again to sync. Your changes are kept.',
  noAccess: 'You no longer have access to this workspace',
  deleted: 'This workspace was deleted',
  removed: 'This workspace was removed from this device',
}

export function SyncStatus() {
  const workspace = useWorkspace()
  const navigate = useNavigate()
  const [sure, setSure] = useState(false)
  const connection = useLive(workspace.connection)
  // What the server has said is not tried again by itself, and nothing is removed by itself: both are for the person to say.
  const gone = connection === 'noAccess' || connection === 'deleted'
  const stopped = gone || connection === 'unauthenticated' || connection === 'removed'
  return (
    <div className="flex items-center gap-2">
      <Badge role="status" variant={connection === 'synced' ? 'secondary' : 'outline'}>
        {words[connection]}
      </Badge>
      {/* Loading the page again is how a web app is updated. Where the server is the one behind, it helps once that is deployed. */}
      {connection === 'incompatible' && (
        <Button variant="outline" size="sm" onClick={() => location.reload()}>
          Update the app
        </Button>
      )}
      {stopped && (
        <Button variant="outline" size="sm" onClick={() => workspace.retry()}>
          Connect again
        </Button>
      )}
      {gone && (
        <Button
          variant="outline"
          size="sm"
          onClick={async () => {
            // Asked once more where something was never sent.
            if (await leave(workspace, sure)) await navigate({ to: '/' })
            else setSure(true)
          }}
        >
          {sure ? 'Remove it all the same' : 'Remove from this device'}
        </Button>
      )}
    </div>
  )
}
