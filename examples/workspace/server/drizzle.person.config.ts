import { defineConfig } from 'drizzle-kit'

// A person's own.
export default defineConfig({ dialect: 'sqlite', driver: 'durable-sqlite', schema: './person-schema.ts', out: './drizzle/person' })
