import { client, migrate } from '../web/db.ts'
import { startSync } from '../web/sync.ts'
import * as todos from '../web/todos.ts'

// The app's server is here.
const { WebSocket } = window
window.WebSocket = class extends WebSocket {
  constructor(url: string | URL) {
    super(String(url).replace('wss://todos.example', `ws://${location.host}/server`))
  }
}

// The app, with no screen: what the page that holds it does with it is what its screens would.
export const app = { client, migrate, startSync, todos }
Object.assign(window, { app })
parent.postMessage('ready', '*')
