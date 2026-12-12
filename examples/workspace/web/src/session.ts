import { createAuthClient } from 'better-auth/client'

// Sign-in is the app's own, here Better Auth. Its session is kept by the
// browser, so the person is still signed in with no network.
export const authClient = createAuthClient({ baseURL: 'https://workspace.example' })

/** The id of whoever is signed in. It is what the server knows them by. */
export const me = (await authClient.getSession()).data?.user.id ?? null
