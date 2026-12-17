import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import sqlocal from 'sqlocal/vite'
import { createServer } from 'vite'
import { Host } from '../../../packages/durable-objects/test/host.ts'
import { inChrome } from '../../../packages/sqlocal/test/chrome.ts'

// Databases from before there was sync, opened by the app that has it: in a Chrome, with the example's own migrations, its
// own `startSync`, the client that is built, and its actor in workerd.

const here = import.meta.dirname
const folder = mkdtempSync(`${tmpdir()}/mofu-todos-`)
const host = await new Host(mkdtempSync(`${folder}/h-`), { entry: `${here}/actor.ts`, alias: { '@mofu-sync/durable-objects': resolve(here, '../../workspace/web/test/proposed.ts') } }).start()
const server = await createServer({
  configFile: false, root: resolve(here, '..'), logLevel: 'error', cacheDir: `${folder}/vite`,
  plugins: [sqlocal()],
  resolve: { alias: { '@mofu-sync/client': `${here}/client.ts` } },
  optimizeDeps: { entries: ['test/page.ts', 'test/app.ts'] },
  server: { port: 5197, fs: { allow: [resolve(here, '../../..')] }, proxy: { '/server': { target: `http://${host.at}`, ws: true, rewrite: (path) => path.slice('/server'.length) } } },
})
await server.listen()
after(async () => {
  await server.close()
  await host.stop()
  rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})
test('an app that gains sync, in a browser', { timeout: 110_000 }, async () => {
  const shown = await inChrome(`${server.resolvedUrls!.local[0]!}test/index.html`, folder)
  console.log(shown)
  assert.match(shown, /all passed$/)
})
