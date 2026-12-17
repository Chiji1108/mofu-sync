import { client, migrate } from '../web/db.ts'
import { startSync } from '../web/sync.ts'
import * as todos from '../web/todos.ts'

// The app, with no screen: what the page that holds it does with it is what its screens would.
export const app = { client, migrate, startSync, todos }
Object.assign(window, { app })
parent.postMessage('ready', '*')
