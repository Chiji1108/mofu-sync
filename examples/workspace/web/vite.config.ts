import { cloudflare } from '@cloudflare/vite-plugin'
import tailwindcss from '@tailwindcss/vite'
import { tanstackRouter } from '@tanstack/router-plugin/vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url))

export default defineConfig({
  // The router's plugin makes the routes from the files of src/routes.
  // Cloudflare's runs the app's server beside the page, as `cloudflare.config.ts` says it.
  plugins: [tanstackRouter({ target: 'react' }), react(), tailwindcss(), cloudflare()],
  // Two pages: the app, and the one where a person signs in, which opens no database.
  environments: { client: { build: { rollupOptions: { input: [at('./index.html'), at('./sign-in.html')] } } } },
  resolve: {
    alias: {
      '@': at('./src'),
      '@mofu-sync/opfs': at('../../../packages/opfs/src/index.ts'),
    },
  },
})
