import { defineConfig } from 'drizzle-kit'

export default defineConfig({ dialect: 'sqlite', driver: 'durable-sqlite', schema: './server/schema.ts', out: './server/drizzle' })
