import { defineConfig } from 'drizzle-kit'

// This browser's tables. Drizzle Kit writes the SQL from them.
export default defineConfig({ dialect: 'sqlite', schema: './src/schema.ts', out: './drizzle' })
