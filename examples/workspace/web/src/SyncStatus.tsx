import type { Status } from '@mofu-sync/client'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import { leave } from './leave.ts'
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
  const { name, actor } = useWorkspace()
  const navigate = useNavigate()
  const [sure, setSure] = useState(false)
  const status = useStatus(actor)
  // What the server has said is not tried again by itself, and nothing is removed by itself: both are for the person to say.
  const stopped = status === 'refused' || status === 'ended' || status === 'unauthenticated'
  return (
    <div className="flex items-center gap-2">
      <Badge role="status" variant={status === 'synced' ? 'secondary' : 'outline'}>
        {words[status]}
      </Badge>
      {stopped && (
        <Button variant="outline" size="sm" onClick={() => void actor.connect()}>
          Connect again
        </Button>
      )}
      {stopped && status !== 'unauthenticated' && (
        <Button
          variant="outline"
          size="sm"
          onClick={async () => {
            // Asked once more where something was never sent.
            if (await leave(name, sure)) await navigate({ to: '/' })
            else setSure(true)
          }}
        >
          {sure ? 'Remove it all the same' : 'Remove from this device'}
        </Button>
      )}
    </div>
  )
}
