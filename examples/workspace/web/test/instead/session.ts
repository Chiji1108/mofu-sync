/** No sign-in: `?device=3f9c-alice-phone` is a phone of Alice's. */
export const me = new URLSearchParams(location.search).get('device')!.split('-')[1]!

// The app's server is here, and is told who asks.
const { fetch } = window
window.fetch = (to, init) => fetch(`${String(to).replace('https://workspace.example', '/server')}?as=${me}`, init)
