import { flushSync } from 'react-dom'
import { create } from 'zustand'
import { client, letGo, open } from './db.ts'
import { say } from './notices.ts'
import { authClient, me } from './session.ts'
import { closeAccount, database, sync } from './sync.ts'

export const useExitMessage = create<string | null>(() => null)

function leave() {
  // Remove the account's entire view tree before closing its subscriptions.
  // File deletion can take much longer if another tab is suspended.
  flushSync(() => useExitMessage.setState('Closing this account…'))
  closeAccount()
}

/** Drop this tab's UI, subscriptions and SQLite connection without deleting the file. */
export async function closeTab({ discardUncommitted = false } = {}) {
  leave()
  // Remote sign-out must also release a tab blocked by an unfinished
  // application transaction. Terminating its worker rolls that transaction back.
  if (discardUncommitted) await client.destroy(true)
  else await database.close()
}

// Signed out in another tab, or someone else signed in there: this one shows nothing of theirs any more.
// A tab the browser had stopped may not have been told, and looks again as it is shown.
const look = async () => {
  if (!useExitMessage.getState() && localStorage.getItem('me') !== me) {
    // An unload can release the Web Lock before the SQLite worker closes
    // its OPFS handles. Keep the shared lock until that worker has exited.
    try {
      await closeTab({ discardUncommitted: true })
    } catch {
      // Navigating away also terminates a failed SQLite worker.
    }
    location.replace('/')
  }
}
addEventListener('storage', ({ key }) => (key === 'me' || key === null) && look())
addEventListener('pageshow', ({ persisted }) => persisted && look())
document.addEventListener('visibilitychange', () => document.hidden || look())

// Signing out takes what is the person's off this device: the database with every
// workspace in it, and the files. Whether what was never sent may be lost is theirs to say.
export async function signOut(discard = false): Promise<'confirm' | 'retry' | 'done'> {
  if (sync.pending.current.length > 0 && !discard) {
    say('Some changes or files have not reached the server yet')
    return 'confirm'
  }
  // First, as it needs the network: without it nothing here is touched.
  const signedOut = await authClient.signOut().then(
    (result) => !result.error,
    () => false,
  )
  if (!signedOut) {
    say('Could not confirm sign-out. Check your connection and try again.')
    return 'retry'
  }
  // The other tabs are told to leave. That they have left is known only once each has let go of the file: a tab that is
  // stopped, or in the middle of something, has not heard yet.
  leave()
  if (localStorage.getItem('me') === me) localStorage.removeItem('me')
  letGo()
  const waiting = setTimeout(() => useExitMessage.setState('Close the other tabs of this app to remove your local data.'), 2000)
  try {
    await navigator.locks.request(open, async () => {
      await client.deleteDatabaseFile(undefined, true)
      const kept = await navigator.storage.getDirectory()
      try {
        await kept.removeEntry(`files-${me}`, { recursive: true })
      } catch (error) {
        if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error
      }
    })
    location.replace('/')
  } catch {
    useExitMessage.setState('Signed out. Some local data could not be removed. Clear site data before sharing this browser.')
  } finally {
    clearTimeout(waiting)
  }
  return 'done'
}
