import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer as listen } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { cloudflare } from '@cloudflare/vite-plugin'
import react from '@vitejs/plugin-react'
import sqlocal from 'sqlocal/vite'
import { createServer } from 'vite'
import { inChrome } from '../../../packages/sqlocal/test/chrome.ts'

// The quickstart as its page says to do it, in a Chrome: the app's own page and its own Worker, run by the plugins `pnpm dev`
// runs them by. What differs from `vite.config.ts` is where things are kept, so that a list from before is not in the way.

const here = import.meta.dirname
const folder = mkdtempSync(`${tmpdir()}/mofu-quickstart-`)
const start = async () =>
  (
    await createServer({
      configFile: false, root: resolve(here, '..'), logLevel: 'error', cacheDir: `${folder}/vite`,
      plugins: [react(), sqlocal(), cloudflare({ persistState: { path: `${folder}/state` }, inspectorPort: false })],
      optimizeDeps: { entries: ['index.html', 'test/page.ts'] },
      server: { port: 5196, strictPort: true, fs: { allow: [resolve(here, '../../..')] } },
    })
  ).listen()

let server = await start()
// "Stop the server" and "start the server again", which the page asks for when it comes to them.
const control = listen(async (request, response) => {
  if (request.url === '/stop') await server.close()
  if (request.url === '/start') server = await start()
  response.writeHead(200, { 'access-control-allow-origin': '*' }).end()
}).listen(0, '127.0.0.1')
await once(control, 'listening')

after(async () => {
  control.close()
  await server.close()
  rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})
test('the quickstart in a browser', { timeout: 110_000 }, async () => {
  const shown = await inChrome(`http://localhost:5196/test/page.html?control=${(control.address() as AddressInfo).port}`, folder)
  console.log(shown)
  assert.match(shown, /all passed$/)
})
