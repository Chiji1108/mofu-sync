import { defineConfig } from 'drizzle-kit'

// The app's own database, in D1.
export default defineConfig({ dialect: 'sqlite', schema: './app-schema.ts', out: './drizzle/app' })
