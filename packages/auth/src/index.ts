import { SignJWT, jwtVerify, type JWTPayload } from 'jose'
import { credentials, type Authenticate, type Principal } from '@mofu-sync/durable-objects'
import { maximumLeaseSeconds, type SessionDirectory } from './directory.ts'

export { SessionDirectory } from './directory.ts'
export type Login = Principal & { session: { id: string; expiresAt: number } }
export type TokenOptions = {
  /** A dedicated high-entropy signing secret shared only by these Workers. */
  secret: string
  /** Unique to this deployment. */
  issuer: string
  sessions: DurableObjectNamespace<SessionDirectory<any>>
  lifetimeSeconds?: number
}
const audience = 'mofu-sync'
const type = 'mofu-sync+jwt'
const headers = { 'cache-control': 'no-store', 'content-type': 'application/json' }
const denied = () => new Response(null, { status: 401, headers })

/** Optional signed credentials. Use routeSync({authenticate}) directly for
 * another authentication system. Keep the original provider credential at
 * the issuer and send the short-lived credential only to the sync Worker. */
export function syncTokens(options: TokenOptions) {
  const { issuer, sessions, lifetimeSeconds = 180 } = options
  const secret = new TextEncoder().encode(options.secret)
  if (!issuer || secret.length < 32)
    throw new Error('Provide a deployment issuer and a dedicated random secret of at least 32 bytes')
  if (!Number.isSafeInteger(lifetimeSeconds) || lifetimeSeconds < 1 || lifetimeSeconds > maximumLeaseSeconds)
    throw new Error('Choose a token lifetime between 1 and ' + maximumLeaseSeconds + ' seconds')

  const issue = async (request: Request, identify: (request: Request) => Promise<Login | null>) => {
    if (request.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } })
    const origin = request.headers.get('origin')
    if (origin && origin !== new URL(request.url).origin) return new Response(null, { status: 403 })
    const login = await identify(request)
    if (!login?.identity || !login.session?.id) return denied()
    const { identity, session, installation } = login
    const now = Date.now()
    const expires = Math.floor(Math.min(now + lifetimeSeconds * 1000, session.expiresAt) / 1000)
    if (!Number.isSafeInteger(expires) || expires * 1000 <= now) return denied()
    if (!(await sessions.getByName(identity).issue(session.id, expires * 1000))) return denied()
    const token = await new SignJWT({ sid: session.id, ...(installation && { installation }) })
      .setProtectedHeader({ alg: 'HS256', typ: type })
      .setIssuer(issuer)
      .setAudience(audience)
      .setSubject(identity)
      .setIssuedAt(Math.floor(now / 1000))
      .setExpirationTime(expires)
      .sign(secret)
    return Response.json({ identity, token, expiresAt: expires * 1000, serverTime: Date.now() }, { headers })
  }

  const authenticate: Authenticate = async (request, target) => {
    const token = credentials(request)
      .get('authorization')
      ?.match(/^Bearer ([^\s]+)$/i)?.[1]
    if (!token || token.length > 8192) return null
    let claims: JWTPayload
    try {
      const { payload } = await jwtVerify(token, secret, {
        algorithms: ['HS256'],
        issuer,
        audience,
        typ: type,
        requiredClaims: ['exp', 'iat', 'sub', 'sid'],
        maxTokenAge: lifetimeSeconds,
      })
      claims = payload
    } catch {
      return null
    }
    const { sub: identity, sid, exp, installation } = claims
    if (!identity || typeof sid !== 'string' || !sid || !exp || (installation !== undefined && typeof installation !== 'string'))
      return null
    const expiresAt = exp * 1000
    // A directory outage is transient. Let the Worker report it as a server
    // error so a client retains the outbox and can retry with backoff.
    if (!(await sessions.getByName(identity).admit(sid, expiresAt, target))) return null
    return { identity, installation, session: { id: sid, expiresAt } }
  }
  return { issue, authenticate, endSession: (identity: string, id: string) => sessions.getByName(identity).endSession(id) }
}
