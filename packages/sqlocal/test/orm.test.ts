import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import sqlocal from 'sqlocal/vite'
import { createServer } from 'vite'
import { notes } from '../../../native/test/host.ts'
import { inChrome } from './chrome.ts'

test('the generated SDK synchronizes over HTTP across browser databases and shares one leader per file', async (t) => {
  const folder = mkdtempSync(`${tmpdir()}/mofu-orm-`)
  const host = await notes()
  t.after(async () => {
    await host.close()
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  const target = new URL(host.server).origin
  const server = await createServer({
    configFile: false,
    root: import.meta.dirname,
    logLevel: 'error',
    cacheDir: `${folder}/vite`,
    plugins: [sqlocal()],
    server: { port: 0, hmr: false, proxy: { '/sync': { target, changeOrigin: true, headers: { origin: target } } } },
  })
  await server.listen()
  t.after(() => server.close())
  const shown = await inChrome(server.resolvedUrls!.local[0] + 'orm.html', folder)
  assert.match(shown, /all passed$/)
})
