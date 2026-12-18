import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { bearer } from 'better-auth/plugins'
import { drizzle } from 'drizzle-orm/d1'
import * as schema from './app-schema.ts'

// Sign-in is the app's own: here Better Auth, with its tables in D1. Mofu
// sees none of it. It is given the id of whoever is signed in.
export const auth = (env: { DB: D1Database; AUTH_SECRET: string }) =>
  betterAuth({
    database: drizzleAdapter(drizzle(env.DB), { provider: 'sqlite', schema }),
    secret: env.AUTH_SECRET,
    emailAndPassword: { enabled: true },
    plugins: [bearer()], // a session can be sent as a token, not only as a cookie
  })
