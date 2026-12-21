/** No sign-in: `?device=3f9c-alice-phone` is a phone of Alice's. */
export const me = new URLSearchParams(location.search).get('device')?.split('-')[1] ?? 'guest'

/** Who the server takes a request to be from: one for the whole browser, as a cookie is. Where no test says, whoever the tab is of. */
export const cookie = () => localStorage.getItem('cookie') ?? me

// The app's server is here, and is told who asks.
const { fetch } = window
window.fetch = (to, init) => {
  const url = new URL(`/server${String(to)}`, location.href)
  url.searchParams.set('as', cookie())
  return fetch(url, init)
}

// So are its sockets. The device's network is taken away as the system would, or is slow: what is sent leaves so much later.
const { WebSocket } = window
const sockets = new Set<WebSocket>()
let offline = sessionStorage.getItem('syncPaused') === 'yes'
let late = 0
window.WebSocket = class extends WebSocket {
  constructor(to: string | URL) {
    if (offline) throw new Error('no network')
    super(`${String(to).replace(`//${location.host}`, `//${location.host}/server`)}?as=${cookie()}`)
    sockets.add(this)
    this.addEventListener('close', () => sockets.delete(this))
  }
  override send(message: string) {
    setTimeout(() => this.readyState === this.OPEN && super.send(message), late)
  }
}
Object.assign(window, {
  network(on: boolean, ms = 0) {
    offline = !on
    late = ms
    if (on) return window.dispatchEvent(new Event('online'))
    for (const socket of sockets) {
      socket.close()
      // At once, and not when the other end has answered.
      socket.dispatchEvent(new CloseEvent('close'))
    }
  },
})

// As a tab the browser has stopped: it is not told of what another does. A window calls its listeners in the order they came.
if (sessionStorage.getItem('deaf')) addEventListener('storage', (e) => e.stopImmediatePropagation())

// Signing out, of which only the app's own part is here to be tried.
export const authClient = { signOut: async () => ({ error: null }) }

// A browser without a window would say no, and the app would say that.
navigator.storage.persist = async () => true
