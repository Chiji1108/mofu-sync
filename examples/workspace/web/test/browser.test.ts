import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import sqlocal from 'sqlocal/vite'
import { createServer, type Plugin } from 'vite'
import { Host } from '../../../../packages/durable-objects/test/host.ts'
import { inChrome } from '../../../../packages/sqlocal/test/chrome.ts'

// The example app in a Chrome, several devices of it side by side, and its actors in workerd. Its screens, queries and checks
// are the example's own files, on Mofu's own packages. `instead` has who is signed in and where the server is, and the same
// `mofu()` without attachments, which are not built; `unbuilt.ts` leaves out the same of the server.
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
const host = await new Host(mkdtempSync(`${folder}/h-`), {
  entry: `${here}/actor.ts`, alias: { '@mofu-sync/durable-objects': `${here}/unbuilt.ts` },
  actors: { WORKSPACES: 'TestWorkspace', PEOPLE: 'PersonActor' },
}).start()
const server = await createServer({
  configFile: false, root: resolve(here, '..'), logLevel: 'error', cacheDir: `${folder}/vite`,
  plugins: [instead, react(), tailwindcss(), sqlocal()],
  resolve: { alias: { '@': src } },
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
  test('the example in a browser', { timeout: 110_000 }, async () => {
    const shown = await inChrome(`${at}test/page.html`, folder)
    console.log(shown)
    assert.match(shown, /all passed$/)
  })
}
