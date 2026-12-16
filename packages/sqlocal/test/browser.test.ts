import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import sqlocal from 'sqlocal/vite'
import { createServer } from 'vite'
import { Host } from '../../durable-objects/test/host.ts'
import { inChrome } from './chrome.ts'

// The page in a Chrome of its own, with an empty profile and no window, and a Durable Object in workerd behind it. With
// `OPEN=1` it is only served, to be looked at in any browser.

const folder = mkdtempSync(`${tmpdir()}/mofu-browser-`)
const host = await new Host(mkdtempSync(`${folder}/h-`)).start()
const target = `http://${host.at}`
const server = await createServer({
  configFile: false, root: import.meta.dirname, logLevel: 'error', cacheDir: `${folder}/vite`,
  plugins: [sqlocal()],
  server: { port: 5199, proxy: { '/do': target, '/sync': { target, ws: true, rewrite: (path) => path.replace(/^\/sync\/[^?]*/, '/') } } },
})
await server.listen()
const page = server.resolvedUrls!.local[0]!

if (process.env.OPEN) console.log(page)
else {
  after(async () => {
    await server.close()
    await host.stop()
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  test('the client in a browser', { timeout: 110_000 }, async () => {
    const shown = await inChrome(page, folder)
    console.log(shown)
    assert.match(shown, /all passed$/)
  })
}
