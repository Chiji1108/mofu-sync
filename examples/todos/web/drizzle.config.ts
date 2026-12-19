import { defineConfig } from 'drizzle-kit'

export default defineConfig({ dialect: 'sqlite', schema: './web/schema.ts', out: './web/drizzle' })
