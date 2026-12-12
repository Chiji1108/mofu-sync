import tailwindcss from '@tailwindcss/vite'
import { tanstackRouter } from '@tanstack/router-plugin/vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import sqlocal from 'sqlocal/vite'
import { defineConfig } from 'vite'

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url))

export default defineConfig({
  // The router's plugin makes the routes from the files of src/routes.
  // SQLocal's serves the page cross-origin isolated, which its SQLite
  // needs to keep a database in the browser.
  plugins: [tanstackRouter({ target: 'react' }), react(), tailwindcss(), sqlocal()],
  resolve: {
    alias: {
      '@': at('./src'),
      // Mofu is not built. Its packages are the proposed API as
      // declarations, so the app is type-checked against them and does
      // not run yet.
      '@mofu-sync/client': at('../../../packages/api/src/client.ts'),
      '@mofu-sync/drizzle': at('../../../packages/api/src/drizzle.ts'),
      '@mofu-sync/sqlocal': at('../../../packages/api/src/sqlocal.ts'),
      '@mofu-sync/yjs': at('../../../packages/api/src/yjs.ts'),
      '@mofu-sync/better-auth': at('../../../packages/api/src/better-auth.ts'),
    },
  },
})
