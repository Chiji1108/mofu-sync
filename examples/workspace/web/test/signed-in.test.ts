import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { createServer } from 'vite'
import { inChrome } from '../../../../packages/browser/test/chrome.ts'
import { worker } from './worker.ts'

// The example app in a Chrome with nothing of it replaced, from the sign-in page on: `browser.test.ts` says who is signed in
// in the address, and so runs neither the sign-in page, nor `session.ts`, nor the app's own `sync.ts`, nor signing out.
// The Worker is the example's own, in workerd. What is the Worker's is sent to it, by the paths `cloudflare.config.ts` names.

const here = import.meta.dirname
const folder = mkdtempSync(`${tmpdir()}/mofu-signed-in-`)
const host = await worker()
const to = { target: `http://${host.at}`, ws: true }
const server = await createServer({
  configFile: false, root: resolve(here, '..'), logLevel: 'error', cacheDir: `${folder}/vite`,
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': resolve(here, '../src'), '@mofu-sync/opfs': resolve(here, '../../../../packages/opfs/src/index.ts') } },
  optimizeDeps: { entries: ['src/main.tsx', 'src/sign-in.tsx', 'test/signed-in.ts'] },
  server: {
    // A full-page reload would rerun the signed-out assertion with the
    // session just created by the test. Ignore edits in this test server.
    hmr: false, watch: null,
    port: 5195, strictPort: true, fs: { allow: [resolve(here, '../../../..')] },
    proxy: { '^/(api|sync)/': to, '^/workspaces(\\?|$)': to, '^/workspaces/[^/]+/(members/|search(\\?|$))': to, '^/search([/?]|$)': to },
  },
})
await server.listen()

after(async () => {
  await server.close()
  await host.stop()
  rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})
test('the example from its sign-in page, in a browser', { timeout: 110_000 }, async () => {
  const shown = await inChrome('http://localhost:5195/test/signed-in.html', folder)
  console.log(shown)
  assert.match(shown, /all passed$/)
})
