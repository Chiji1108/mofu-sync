import { credentials } from '@mofu-sync/durable-objects/orm'

// One private account for development. Replace this verifier and each
// actor's connect policy together before allowing other users.
export function identify(request: Request, secret: string | undefined) {
  if (!secret || !/^[0-9a-f]{64}$/.test(secret)) return null
  const header = credentials(request).get('authorization')
  const bearer = 'Bearer ' + secret
  if (header?.length !== bearer.length) return null
  const encoder = new TextEncoder()
  const offered = encoder.encode(header)
  const expected = encoder.encode(bearer)
  return offered.byteLength === expected.byteLength && crypto.subtle.timingSafeEqual(offered, expected)
    ? 'owner' : null
}
