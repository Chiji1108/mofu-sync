import { me } from './session.ts'
import { sync } from './sync.ts'

// The person's own sync actor, held beside whichever workspace is open.
// Its rows arrive in my_tasks. This device only reads them.
export const mine = me ? sync.actor(`people/${me}`) : null
await mine?.connect()
