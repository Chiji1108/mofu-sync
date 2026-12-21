import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { inSafari } from './safari.ts'
import { build, preview } from 'vite'
import { inChrome } from './chrome.ts'

test('a production bundle can open, share, recover and export a persistent file without custom headers', async (t) => {
  const folder = mkdtempSync(tmpdir() + '/mofu-production-')
  t.after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const config = {
    root: import.meta.dirname, configFile: false, logLevel: 'error', cacheDir: folder + '/cache',
    build: { outDir: folder + '/dist', emptyOutDir: true },
  } as const
  await build(config)
  const server = await preview({ ...config, preview: { host: '127.0.0.1', port: 0 } })
  t.after(() => server.close())
  const url = server.resolvedUrls!.local[0]!
  const result = await inChrome(url, folder)
  console.log(result)
  assert.match(result, /all passed$/)

  await inSafari(t, url)
})
