import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import sqlocal from 'sqlocal/vite'
import { createServer, type Plugin } from 'vite'
import { inChrome } from '../../../../packages/sqlocal/test/chrome.ts'
import { worker } from './worker.ts'

// The example app in a Chrome, several devices of it side by side, and its actors in workerd, with the R2 that Miniflare runs.
// Its screens, queries and checks are the example's own files, on Mofu's own packages. `instead` has who is signed in and where
// the server is: many people in one browser, which a cookie cannot say. Signing in is in `server.test.ts`, and its page in `signed-in.test.ts`.
// With `OPEN=1` it is only served, to be looked at: the last address it prints runs the tests, and the others are the app.

const here = import.meta.dirname
const src = resolve(here, '../src')
const instead: Plugin = {
  name: 'instead', enforce: 'pre',
  async resolveId(source, importer, options) {
    if (!importer || !/^(\.|@\/)/.test(source)) return
    const found = await this.resolve(source, importer, { ...options, skipSelf: true })
    const name = found && basename(found.id)
    if (name && dirname(found.id) === src && ['sync.ts', 'session.ts'].includes(name)) return `${here}/instead/${name}`
  },
}

const folder = mkdtempSync(`${tmpdir()}/mofu-workspace-`)
const host = await worker(`${here}/actor.ts`, { WORKSPACES: 'TestWorkspace', PEOPLE: 'PersonActor' })
const server = await createServer({
  configFile: false, root: resolve(here, '..'), logLevel: 'error', cacheDir: `${folder}/vite`,
  plugins: [instead, react(), tailwindcss(), sqlocal()],
  resolve: { alias: { '@': src, '@mofu-sync/opfs': resolve(here, '../../../../packages/opfs/src/index.ts') } },
  optimizeDeps: { entries: ['src/main.tsx', 'test/page.ts'] },
  server: { port: 5198, fs: { allow: [resolve(here, '../../../..')] }, proxy: { '/server': { target: `http://${host.at}`, ws: true, rewrite: (path) => path.slice('/server'.length) } } },
})
await server.listen()
const at = server.resolvedUrls!.local[0]!

if (process.env.OPEN) {
  const channel = await (await fetch(`http://${host.at}/do/workspaces/open/create`, { method: 'POST', body: '{}' })).json()
  for (const who of ['alice', 'bob']) console.log(`${at}workspaces/open/channels/${channel}?device=open-${who}`)
  console.log(`${at}test/page.html`)
} else {
  after(async () => {
    await server.close()
    await host.stop()
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  // Give each group a clean browser profile and its own timeout on slower CI hosts.
  const filter = process.env.MOFU_BROWSER_CASE
  for (const group of filter ? [''] : ['messages', 'collaboration', 'searchAndAccounts']) {
    test(`the example in a browser (${filter || group})`, { timeout: 110_000 }, async () => {
      const page = new URL('test/page.html', at)
      if (filter) page.searchParams.set('case', filter)
      else page.searchParams.set('group', group)
      const shown = await inChrome(page.href, mkdtempSync(`${folder}/chrome-`))
      console.log(shown)
      assert.match(shown, /all passed$/)
    })
  }
}
