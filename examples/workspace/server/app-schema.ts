import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

// The app's own database, in D1: who signs in, as Better Auth keeps them, and the list of workspaces. Mofu reads none of it.

export { workspaces } from './workspaces.ts'

const id = text().primaryKey()
const at = () => integer({ mode: 'timestamp_ms' }).notNull()
const times = { createdAt: at(), updatedAt: at() }

export const user = sqliteTable('user', {
  id,
  name: text().notNull(),
  email: text().notNull().unique(),
  emailVerified: integer({ mode: 'boolean' }).notNull(),
  image: text(),
  ...times,
})

export const session = sqliteTable('session', {
  id,
  expiresAt: at(),
  token: text().notNull().unique(),
  ipAddress: text(),
  userAgent: text(),
  userId: text().notNull().references(() => user.id, { onDelete: 'cascade' }),
  ...times,
})

export const account = sqliteTable('account', {
  id,
  accountId: text().notNull(),
  providerId: text().notNull(),
  userId: text().notNull().references(() => user.id, { onDelete: 'cascade' }),
  accessToken: text(),
  refreshToken: text(),
  idToken: text(),
  accessTokenExpiresAt: integer({ mode: 'timestamp_ms' }),
  refreshTokenExpiresAt: integer({ mode: 'timestamp_ms' }),
  scope: text(),
  password: text(),
  ...times,
})

export const verification = sqliteTable('verification', { id, identifier: text().notNull(), value: text().notNull(), expiresAt: at(), ...times })
