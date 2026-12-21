import { db, migrate } from '../web/db.ts'
import { startSync } from '../web/sync.ts'
import * as todos from '../web/todos.ts'

// The test proxy is the only route with a fake sign-in.
export const app = { get db() { return db }, migrate, startSync: (id: string) => startSync(id, location.origin + '/server/sync'), todos }
Object.assign(window, { app })
parent.postMessage('ready', '*')
