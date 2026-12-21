import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createServer, type PluginOption } from 'vite'
import { inChrome } from './chrome.ts'

/** The page of a package's `test` folder, served by Vite with the framework's plugin and opened in a Chrome of its own. */
export function inBrowser(name: string, root: string, plugins: PluginOption[]) {
  const folder = mkdtempSync(`${tmpdir()}/mofu-${name}-`)
  test(`the client's values and holds in ${name}, in a browser`, { timeout: 110_000 }, async () => {
    const server = await createServer({ configFile: false, root, logLevel: 'error', cacheDir: `${folder}/vite`, plugins, server: { port: 0, fs: { allow: [`${root}/../../..`] } } })
    await server.listen()
    after(async () => {
      await server.close()
      rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    })
    const shown = await inChrome(server.resolvedUrls!.local[0]!, folder)
    assert.match(shown.trim(), /all passed$/)
  })
}
