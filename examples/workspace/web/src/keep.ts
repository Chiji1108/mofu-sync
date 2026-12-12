import { say } from './notices.ts'
import { sync } from './sync.ts'

export async function warn() {
  // A browser may clear a site's storage, and what was not yet sent with
  // it. The app asks the browser to keep it, and says so if it will not.
  if (!(await sync.kept()) && !(await navigator.storage.persist())) {
    say('Changes made offline may be lost if the browser clears this site')
  }
}
