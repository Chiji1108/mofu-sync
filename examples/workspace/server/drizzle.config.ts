import { defineConfig } from 'drizzle-kit'

// The workspace's tables. Drizzle Kit writes the SQL from them, and from what it wrote before.
export default defineConfig({ dialect: 'sqlite', driver: 'durable-sqlite', schema: './schema.ts', out: './drizzle/workspace' })
