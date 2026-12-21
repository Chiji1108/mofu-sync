/** Share one provider across all actors of an open account. A short-lived
 * sync credential is kept in memory and renewed on demand. Absolute device
 * time need not agree with the Worker. */
export function syncToken(options: {
  endpoint: string | URL
  identity: string
  /** Omit for a browser using its same-origin session cookie. */
  session?: () => Promise<string | null>
  fetch?: typeof fetch
}) {
  const { identity, session } = options
  const endpoint = new URL(options.endpoint, globalThis.location?.href)
  if (
    !identity ||
    endpoint.username ||
    endpoint.password ||
    endpoint.hash ||
    (globalThis.location && globalThis.location.origin !== endpoint.origin) ||
    !(
      endpoint.protocol === 'https:' ||
      (endpoint.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname))
    )
  ) {
    throw new Error('Use a same-origin HTTPS token endpoint and an account ID')
  }
  let held: { token: string; until: number; wall: number } | undefined
  let inflight: { promise: Promise<string | null>; cancel(): void } | undefined
  async function issue(signal: AbortSignal) {
    if (signal.aborted) return null
    const credential = await session?.()
    if (signal.aborted || (session && !credential)) return null
    const start = performance.now(),
      wall = Date.now()
    const response = await (options.fetch ?? fetch)(endpoint, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
      cache: 'no-store',
      credentials: session ? 'omit' : 'same-origin',
      headers: credential ? { authorization: 'Bearer ' + credential } : {},
    })
    if (!response.ok || signal.aborted) {
      await response.body?.cancel()
      if (signal.aborted || response.status === 401 || response.status === 403) return null
      throw new Error('Token issuer returned ' + response.status)
    }
    const value = await readCredential(response)
    if (value.identity !== identity || signal.aborted) return null
    const { token, expiresAt, serverTime } = value
    if (
      !token ||
      typeof token !== 'string' ||
      token.length > 8192 ||
      /[^\x21-\x7e]/.test(token) ||
      typeof expiresAt !== 'number' ||
      typeof serverTime !== 'number' ||
      !Number.isSafeInteger(expiresAt) ||
      !Number.isSafeInteger(serverTime) ||
      serverTime <= 0
    )
      throw new Error('Invalid sync credential response')
    const lifetime = Math.min(3_600_000, expiresAt - serverTime)
    const refresh = lifetime - Math.min(30_000, lifetime / 5)
    if (refresh <= performance.now() - start) throw new Error('Credential expired during issuance')
    held = { token, until: start + refresh, wall: wall + refresh }
    return token
  }
  const token = () => {
    if (held && performance.now() < held.until && Date.now() < held.wall) return Promise.resolve(held.token)
    if (!inflight) {
      const controller = new AbortController()
      // A login callback supplied by the app may never complete. Release
      // all callers immediately on sign-out, even in that case.
      const cancelled = Promise.withResolvers<null>()
      const request = Promise.resolve().then(() => issue(controller.signal))
      const issuing = Promise.race([request, cancelled.promise]).finally(() => {
        if (inflight?.promise === issuing) inflight = undefined
      })
      inflight = {
        promise: issuing,
        cancel() {
          cancelled.resolve(null)
          controller.abort()
        },
      }
    }
    return inflight.promise
  }
  return Object.assign(token, {
    invalidate() {
      held = undefined
      inflight?.cancel()
      inflight = undefined
    },
  })
}

// Bound the decoded body even when an issuer streams a chunked response or
// a proxy supplies a compressed response with a small Content-Length.
async function readCredential(response: Response): Promise<Record<string, unknown>> {
  const limit = 16 * 1024
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Missing sync credential response')
  const bytes = new Uint8Array(limit)
  let length = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value.byteLength > limit - length) {
        await reader.cancel()
        throw new Error('Sync credential response exceeds 16 KiB')
      }
      bytes.set(value, length)
      length += value.byteLength
    }
  } finally {
    reader.releaseLock()
  }
  const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)))
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid sync credential response')
  return value as Record<string, unknown>
}
