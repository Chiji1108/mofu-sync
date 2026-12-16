import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import sqlocal from 'sqlocal/vite'
import { createServer } from 'vite'
import { Host, until } from '../../durable-objects/test/host.ts'

// The page in a Chrome of its own, with an empty profile and no window, and a Durable Object in workerd behind it. With
// `OPEN=1` it is only served, to be looked at in any browser.

const chrome = [process.env.CHROME, '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => p && existsSync(p))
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
    assert.ok(chrome, 'there is no Chrome here: say where one is with CHROME')
    const profile = `${folder}/profile`
    const browser = spawn(chrome, ['--headless=new', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', page], { stdio: 'ignore' })
    try {
      const at = `${profile}/DevToolsActivePort`
      await until('the browser starts', () => existsSync(at) && readFileSync(at, 'utf8').includes('\n'), 20_000)
      const port = readFileSync(at, 'utf8').split('\n')[0]
      const tabs = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as { type: string; webSocketDebuggerUrl: string }[]
      const ws = new WebSocket(tabs.find((t) => t.type === 'page')!.webSocketDebuggerUrl)
      await new Promise((open) => ws.addEventListener('open', open))
      let shown = ''
      ws.addEventListener('message', (e) => (shown = JSON.parse(e.data).result?.result?.value ?? shown))
      const ask = setInterval(() => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: `document.querySelector('#out')?.textContent` } })), 200)
      await until('the page is done', () => /passed$|failed$/.test(shown), 90_000).catch(() => {})
      clearInterval(ask)
      console.log(shown)
      assert.match(shown, /all passed$/)
    } finally {
      const ended = new Promise((done) => browser.once('exit', done))
      browser.kill()
      await ended
    }
  })
}
