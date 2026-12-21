import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { build, createServer, preview } from 'vite'
import { inSafari } from '../../../../packages/browser/test/safari.ts'
import { inChrome } from '../../../../packages/browser/test/chrome.ts'

for (const production of [false, true]) {
  const mode = production ? 'production' : 'development'
  test(`React, Vue, Svelte and Solid share SQLite and switch scopes in ${mode}`, async t => {
    const folder = mkdtempSync(`${tmpdir()}/mofu-notes-`)
    t.after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
    const root = resolve(import.meta.dirname, '..')
    const config = {
      root,
      cacheDir: `${folder}/vite`,
      logLevel: 'error' as const,
      build: {
        outDir: `${folder}/dist`,
        emptyOutDir: true,
        rolldownOptions: { input: [resolve(root, 'index.html'), resolve(root, 'test/index.html')] },
      },
    }
    if (production) await build(config)
    const server = production
      ? await preview({ ...config, preview: { host: '127.0.0.1', port: 0 } })
      : await (await createServer({ ...config, server: { port: 0 } })).listen()
    t.after(() => server.close())
    const shown = await inChrome(`${server.resolvedUrls!.local[0]}test/`, folder)
    assert.match(shown.trim(), /all passed$/)
    if (production) await inSafari(t, server.resolvedUrls!.local[0] + 'test/')
  })
}
