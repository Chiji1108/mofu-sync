import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build, createServer, preview } from 'vite'
import { inChrome } from '../../../../packages/browser/test/chrome.ts'
import { inSafari } from '../../../../packages/browser/test/safari.ts'

const create = resolve(import.meta.dirname, '../../../../packages/cli/starter/create.ts')
const frameworks = ['react', 'vue', 'svelte', 'solid']

for (const ui of frameworks) {
  test('the standalone ' + ui + ' app validates, saves and reloads tasks', async t => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mofu-starter-')))
    t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
    const root = join(dir, 'test app')
    execFileSync(process.execPath, [create, root, '--ui', ui], { cwd: dir, timeout: 60_000 })
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    for (const name of frameworks) assert.equal(!!pkg.dependencies['@mofu-sync/' + name], name === ui)
    mkdirSync(join(root, 'public'))
    copyFileSync(join(import.meta.dirname, 'starter.html'), join(root, 'public/starter.html'))
    const config = { root, logLevel: 'error' as const }
    for (const production of [false, true]) {
      if (production) await build(config)
      const server = production
        ? await preview({ ...config, preview: { host: '127.0.0.1', port: 0 } })
        : await (await createServer({ ...config, server: { host: '127.0.0.1', port: 0 } })).listen()
      try {
        const url = server.resolvedUrls!.local[0] + 'starter.html'
        const result = await inChrome(url, join(dir, production ? 'build' : 'dev'))
        assert.match(result, /all passed$/)
        if (production) await inSafari(t, url)
      } finally {
        await server.close()
      }
    }
  })
}
