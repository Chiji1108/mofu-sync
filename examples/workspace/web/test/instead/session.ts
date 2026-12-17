/** No sign-in: `?device=3f9c-alice-phone` is a phone of Alice's. */
export const me = new URLSearchParams(location.search).get('device')!.split('-')[1]!

// The app's server is here, and is told who asks.
const { fetch } = window
window.fetch = (to, init) => {
  const url = new URL(String(to).replace('https://workspace.example', '/server'), location.href)
  url.searchParams.set('as', me)
  return fetch(url, init)
}

// Signing out, of which only the app's own part is here to be tried.
export const authClient = { signOut: async () => ({ error: null }) }

// A browser without a window would say no, and the app would say that.
navigator.storage.persist = async () => true
