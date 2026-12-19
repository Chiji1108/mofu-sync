import { createAuthClient } from 'better-auth/client'

// Sign-in is the app's own, here Better Auth, on the page's own server.
export const authClient = createAuthClient()
