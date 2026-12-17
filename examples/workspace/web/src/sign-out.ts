import { client } from './db.ts'
import { say } from './notices.ts'
import { authClient, me } from './session.ts'
import { sync } from './sync.ts'

// Signed out in another tab, or someone else signed in there: this one shows nothing of theirs any more.
addEventListener('storage', ({ key, newValue }) => {
  if (key === 'me' && newValue !== me) location.assign('/')
})

// Signing out takes what is the person's off this device: the database with every
// workspace in it, and the files. Whether what was never sent may be lost is theirs to say.
export async function signOut(discard = false) {
  if (sync.pending.current.length > 0 && !discard) {
    say('Some changes or files have not reached the server yet')
    return false
  }
  // First, as it needs the network: without it nothing here is touched.
  const { error } = await authClient.signOut()
  if (error) {
    say('You are still signed in: there is no connection')
    return false
  }
  // Every other tab leaves first. One that stayed would go on showing what is theirs, and one in the middle of a write
  // would keep the file from being deleted.
  localStorage.removeItem('me')
  await client.deleteDatabaseFile(undefined, true)
  const kept = await navigator.storage.getDirectory()
  await kept.removeEntry(`files-${me}`, { recursive: true }).catch(() => {}) // none was ever kept
  location.assign('/')
  return true
}
