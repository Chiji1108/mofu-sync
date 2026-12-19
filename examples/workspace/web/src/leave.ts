import { PendingChangesError } from '@mofu-sync/client'
import { say } from './notices.ts'
import type { Workspace } from './workspace.ts'

// Take a workspace off this device. Whether what only this device has may be
// lost is the person's to say: asked again with `discard`, it goes.
export async function leave(workspace: Workspace, discardChanges = false) {
  try {
    await workspace.removeFromDevice({ discardChanges })
    return true
  } catch (error) {
    if (!(error instanceof PendingChangesError)) throw error
    if (error.writes) say('Some changes have not reached the server yet')
    if (error.uploads) say('A photo or a file is only on this device')
    return false
  }
}
