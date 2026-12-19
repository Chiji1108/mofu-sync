import { cloudflare } from '@cloudflare/vite-plugin'
import react from '@vitejs/plugin-react'
import sqlocal from 'sqlocal/vite'
import { defineConfig } from 'vite'

// SQLocal's plugin serves the page cross-origin isolated, which SQLite in a browser needs to keep a database. Cloudflare's runs
// the Worker beside the page.
export default defineConfig({ plugins: [react(), sqlocal(), cloudflare()] })
