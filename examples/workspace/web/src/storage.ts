import { me } from './session.ts'

// Each signed-in account has a separate file. Use ?device=b to try two replicas.
const device = new URLSearchParams(location.search).get('device') ?? 'a'
export const file = `workspace-${me}-${device}.sqlite3`
