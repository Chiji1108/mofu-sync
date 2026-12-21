import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'

// Its own, and not the Durable Objects host's: a package that only opens a page has no use for the rest of that.
const until = async (what: string, is: () => boolean, ms: number) => {
  const end = Date.now() + ms
  while (!is()) {
    if (Date.now() > end) throw new Error(`it was waited for in vain: ${what}`)
    await new Promise((r) => setTimeout(r, 20))
  }
}

const chrome = [process.env.CHROME, '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => p && existsSync(p))

/** Opens a page in a Chrome of its own, with an empty profile and no window, and gives what is in its `#out` once that says it is done. */
export async function inChrome(page: string, folder: string): Promise<string> {
  if (!chrome) throw new Error('there is no Chrome here: say where one is with CHROME')
  const profile = `${folder}/profile`
  const browser = spawn(chrome, ['--headless=new', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', '--window-size=1500,1500', page], { stdio: 'ignore' })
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
    return shown
  } finally {
    const ended = new Promise((done) => browser.once('exit', done))
    browser.kill()
    await ended
  }
}
