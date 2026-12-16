import { createAuthClient } from 'better-auth/client'

// Sign-in is the app's own, here Better Auth.
export const authClient = createAuthClient({ baseURL: 'https://workspace.example' })

// The session is asked of the server. With no network there is no answer,
// and whoever was last signed in on this device still is.
const session = await authClient.getSession()
if (!session.error) localStorage.setItem('me', session.data?.user.id ?? '')

// With nobody signed in there is no database to open yet. The page for it is the app's own, and nothing after this runs here.
if (!localStorage.getItem('me')) {
  location.assign('/sign-in')
  await new Promise(() => {})
}

/** The id of whoever is signed in. It is what the server knows them by. */
export const me = localStorage.getItem('me')!
