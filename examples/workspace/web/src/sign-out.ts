import { client, letGo, open } from './db.ts'
import { say } from './notices.ts'
import { authClient, me } from './session.ts'
import { sync } from './sync.ts'

// Signed out in another tab, or someone else signed in there: this one shows nothing of theirs any more.
// A tab the browser had stopped may not have been told, and looks again as it is shown.
const look = () => {
  if (localStorage.getItem('me') !== me) location.assign('/')
}
addEventListener('storage', ({ key }) => key === 'me' && look())
document.addEventListener('visibilitychange', () => document.hidden || look())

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
  // The other tabs are told to leave. That they have left is known only once each has let go of the file: a tab that is
  // stopped, or in the middle of something, has not heard yet.
  localStorage.removeItem('me')
  letGo()
  const waiting = setTimeout(() => say('Close the other tabs of this app: until then your data stays on this device'), 2000)
  await navigator.locks.request(open, async () => {
    await client.deleteDatabaseFile(undefined, true)
    const kept = await navigator.storage.getDirectory()
    await kept.removeEntry(`files-${me}`, { recursive: true }).catch(() => {}) // none was ever kept
  })
  clearTimeout(waiting)
  location.assign('/')
  return true
}
