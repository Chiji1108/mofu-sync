import { once } from 'node:events'
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { pipeline } from 'node:stream/promises'
import { exchangeType, maxFrame } from '@mofu-sync/definition/exchange'
import { fromDevice } from '@mofu-sync/definition/wire'

export type Operation = 'pull' | 'push' | 'ask' | 'attach' | 'part' | 'complete' | 'download' | 'other'
export type Fault = 'fail' | 'lose' | 'disconnect' | 'duplicate'
export interface Attempt {
  readonly kind: Operation
  readonly pathname: string
  readonly part?: number
}
export interface Event extends Attempt {
  /** What the relay did. No authorization, query strings or bodies are retained. */
  action: Fault | 'forward' | 'pause' | 'offline'
  /** Number of attempts forwarded to the Worker. */
  deliveries: number
  /** Last upstream HTTP status. Offline and failed attempts have no upstream status. */
  status?: number
}

type Match = Operation | ((attempt: Attempt) => boolean)
type Rule =
  { match: Match; action: Fault } | { match: Match; action: 'pause'; after?: Fault; hold: (attempt: Attempt) => Promise<void> }

function classify(incoming: IncomingMessage, pathname: string, data: Buffer): Attempt {
  if (incoming.method === 'POST' && incoming.headers['content-type']?.split(';')[0] === exchangeType && data.length >= 4) {
    const command = data.readUInt32BE(0) + 4
    if (data.length === command) return { kind: 'pull', pathname }
    if (command + 4 < data.length && command + 4 + data.readUInt32BE(command) === data.length) {
      try {
        const { type } = fromDevice(data.subarray(command + 4))
        if (type === 'push' || type === 'ask' || type === 'attach') return { kind: type, pathname }
      } catch {
        // Forward malformed frames unchanged so the Worker's own validation runs.
      }
    }
  }
  if (pathname.includes('/attachments/')) {
    if (incoming.method === 'GET') return { kind: 'download', pathname }
    if (incoming.method === 'POST') return { kind: 'complete', pathname }
    if (incoming.method === 'PUT') return { kind: 'part', part: Number(pathname.split('/').at(-1)), pathname }
  }
  return { kind: 'other', pathname }
}

function headers(message: IncomingMessage) {
  const copy = { ...message.headers }
  for (const name of [
    ...(copy.connection ?? '').split(','),
    'host',
    'connection',
    'transfer-encoding',
    'keep-alive',
    'upgrade',
    'trailer',
    'expect',
  ]) {
    delete copy[name.trim().toLowerCase()]
  }
  return copy
}

/**
 * Give each test device its own loopback URL. Failures happen at the HTTP
 * boundary, so native clients can use the same test as a Node client.
 * Only use with a disposable local Worker and test credentials.
 */
export async function testLink(server: string) {
  const target = new URL(server)
  if (
    target.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname) ||
    target.username ||
    target.password ||
    target.search ||
    target.hash
  )
    throw new Error('testLink requires a local HTTP URL without credentials, query or fragment')
  const rules: Rule[] = []
  const events: Event[] = []
  const gates = new Set<() => void>()
  const closing = new AbortController()
  let offline = false
  let upgrades = 0

  async function handle(incoming: IncomingMessage, reply: ServerResponse) {
    const path = incoming.url ?? ''
    if (!path.startsWith('/') || path.startsWith('//')) return reply.writeHead(400).end()
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of incoming) {
      size += chunk.length
      if (size > 2 * (maxFrame + 4)) return reply.writeHead(413).end()
      chunks.push(chunk)
    }
    const data = Buffer.concat(chunks, size)
    const attempt = classify(incoming, path.split('?')[0]!, data)
    const index = offline
      ? -1
      : rules.findIndex(({ match }) => (typeof match === 'string' ? attempt.kind === match : match(attempt)))
    const rule = index === -1 ? undefined : rules.splice(index, 1)[0]
    const event: Event = { ...attempt, action: offline ? 'offline' : (rule?.action ?? 'forward'), deliveries: 0 }
    events.push(event)
    if (rule?.action === 'pause') {
      await rule.hold(attempt)
      if (rule.after) event.action = rule.after
    }
    if (closing.signal.aborted || reply.destroyed) return
    if (event.action === 'offline' || event.action === 'fail') return reply.writeHead(503).end()

    const forward = async () => {
      event.deliveries++
      const upstream = request(target, {
        path,
        method: incoming.method,
        headers: { ...headers(incoming), 'content-length': data.length },
        signal: closing.signal,
      })
      upstream.end(data)
      const [response] = (await once(upstream, 'response')) as [IncomingMessage]
      event.status = response.statusCode
      return response
    }

    let response = await forward()
    if (
      response.statusCode! >= 200 &&
      response.statusCode! < 300 &&
      (event.action === 'lose' || event.action === 'disconnect' || event.action === 'duplicate')
    ) {
      // Read the entire server response before losing the acknowledgement.
      // In particular, a streamed POST can commit after sending HTTP 200.
      for await (const _ of response) {
        /* discard */
      }
      if (event.action === 'disconnect') return reply.destroy()
      if (event.action === 'lose') return reply.writeHead(503).end()
      response = await forward()
    }
    reply.writeHead(response.statusCode!, headers(response))
    await pipeline(response, reply)
  }

  const relay = createServer((incoming, reply) => {
    handle(incoming, reply).catch(() => {
      if (reply.headersSent) reply.destroy()
      else reply.writeHead(502).end()
    })
  })
  relay.on('upgrade', (_, socket) => {
    upgrades++
    socket.destroy()
  })
  relay.listen(0, '127.0.0.1')
  await once(relay, 'listening')
  const origin = 'http://127.0.0.1:' + (relay.address() as AddressInfo).port
  let stopped: Promise<void> | undefined
  function stop() {
    if (!stopped) {
      stopped = once(relay, 'close').then(() => {})
      closing.abort()
      for (const release of gates) release()
      relay.close()
      relay.closeAllConnections()
    }
    return stopped
  }

  return {
    url: origin + (target.pathname === '/' ? '' : target.pathname),
    get upgrades() {
      return upgrades
    },
    get offline() {
      return offline
    },
    set offline(value: boolean) {
      offline = value
    },
    get events(): readonly Readonly<Event>[] {
      return events
    },
    clear() {
      events.length = 0
    },
    /** Rules run once, in order among matching requests. Offline requests leave rules intact. */
    next(match: Match, action: Fault) {
      closing.signal.throwIfAborted()
      rules.push({ match, action })
    },
    /** Hold the next request before dispatch. Entered resolves to undefined if cancelled. */
    pauseNext(match: Match, after?: Fault) {
      closing.signal.throwIfAborted()
      const entered = Promise.withResolvers<Attempt | undefined>()
      const resume = Promise.withResolvers<void>()
      const rule: Rule = {
        match,
        action: 'pause',
        after,
        hold(attempt) {
          entered.resolve(attempt)
          return resume.promise
        },
      }
      function release() {
        const index = rules.indexOf(rule)
        if (index !== -1) rules.splice(index, 1)
        gates.delete(release)
        entered.resolve(undefined)
        resume.resolve()
      }
      gates.add(release)
      rules.push(rule)
      return { entered: entered.promise, release }
    },
    stop,
    [Symbol.asyncDispose]: stop,
  }
}
