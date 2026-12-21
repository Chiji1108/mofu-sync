import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { execFileSync } from 'node:child_process'

/** Opt in with a booted iOS simulator. The test page sends its result back over loopback. */
export async function inSafari(t: TestContext, url: string) {
  const device = process.env.MOFU_SAFARI_UDID
  if (!device) return
  const done = Promise.withResolvers<string>()
  const report = createServer(async (request, response) => {
    response.setHeader('Access-Control-Allow-Origin', new URL(url).origin)
    if (request.method !== 'POST' || request.headers.origin !== new URL(url).origin) {
      response.writeHead(400).end()
      return
    }
    let result = ''
    for await (const chunk of request) result += chunk
    console.log(request.headers['user-agent'], result)
    if (/passed$|failed$/.test(result)) done.resolve(result)
    response.end()
  }).listen(0, '127.0.0.1')
  t.after(() => { report.close() })
  await once(report, 'listening')
  const address = report.address()
  assert(address && typeof address === 'object')
  execFileSync('xcrun', ['simctl', 'openurl', device, url + '?report=' + address.port])
  const timer = setTimeout(() => done.reject(new Error('Safari did not finish')), 45_000)
  t.after(() => clearTimeout(timer))
  assert.match(await done.promise, /all passed$/)
}
