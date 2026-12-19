import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createServer } from 'vite'
import { inChrome } from '../../sqlocal/test/chrome.ts'

// The page in a Chrome of its own, with an empty profile and no window. With `OPEN=1` it is only served, to be looked at in any browser.

const folder = mkdtempSync(`${tmpdir()}/mofu-opfs-`)
const server = await createServer({ configFile: false, root: import.meta.dirname, logLevel: 'error', cacheDir: `${folder}/vite`, server: { port: 5198 } })
await server.listen()
const page = server.resolvedUrls!.local[0]!

if (process.env.OPEN) console.log(page)
else {
  after(async () => {
    await server.close()
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  test('attachments in a browser\'s own file system', { timeout: 110_000 }, async () => {
    const shown = await inChrome(page, folder)
    console.log(shown)
    assert.match(shown, /all passed$/)
  })
}
