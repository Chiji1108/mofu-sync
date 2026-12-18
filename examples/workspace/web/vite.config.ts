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
      // Attachments are not built. Their package is the proposed API as
      // declarations, so the app is type-checked against it and does
      // not run as it is yet.
      '@mofu-sync/opfs': at('../../../packages/opfs/src/index.ts'),
    },
  },
})
