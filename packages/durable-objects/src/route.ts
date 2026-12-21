import type { Authenticate, Principal } from './session.ts'
import { toActor } from './actor.ts'
import { file, type Answered, type Asked } from './files.ts'

/**
 * Send a device's request on to its sync actor, and tell the actor who is
 * asking. The address ends in `/<kind>/<id>`, as `server` of the client has it begin: `/sync/workspace/3f9c`.
 *
 * A request for an attachment is answered here, in the Worker: the actor
 * says whether this identity may, and the bytes go between the device and
 * `bucket` without passing through the actor.
 */
export async function routeSync(
  request: Request,
  to: {
    /** The namespace of each kind of actor, by the name its definition has. */
    actors: Record<string, DurableObjectNamespace<any>>
    /** The bucket the actors were given. */
    bucket?: R2Bucket
    /** Sites but this one whose pages may connect. A page of any other is refused. */
    origins?: string[]
  } & (
    | { authenticate: Authenticate; identity?: never }
    | { identity: string | null; installation?: string; session?: Principal['session']; authenticate?: never }
  ),
): Promise<Response> {
  const { origin, pathname } = new URL(request.url)
  // Split before decoding. An encoded slash belongs to one actor id.
  // Reject malformed paths before looking up the namespace or session.
  let segments: string[]
  try {
    segments = pathname.split('/').map(decodeURIComponent)
  } catch {
    return new Response(null, { status: 400 })
  }
  if (segments.some((part) => part.includes('\0'))) return new Response(null, { status: 400 })
  // An attachment's address is its actor's, then `attachments` and its id; a part's has its upload and its number after that.
  const actorAt = (after: number) => {
    const [kind, id, ...path] = segments.slice(-2 - after)
    return kind && id && Object.hasOwn(to.actors, kind) && (after === 0 || path[0] === 'attachments')
      ? { kind, id, actor: (to.actors[kind] as DurableObjectNamespace).getByName(id), path: path.slice(1) }
      : undefined
  }
  const socket = request.headers.get('upgrade') === 'websocket'
  const found = (!socket && actorAt(request.method === 'PUT' ? 4 : request.method === 'POST' ? 3 : 2)) || actorAt(0)
  if (!found) return new Response('there is no such sync actor', { status: 404 })
  const from = request.headers.get('origin')
  if (from !== null && from !== origin && !to.origins?.includes(from))
    return new Response('a page of another site', { status: 403 })
  const caller = to.authenticate ? await to.authenticate(request, { kind: found.kind, id: found.id, socket }) : to
  const identity = caller?.identity ?? null
  if (found.path.length === 0)
    return toActor(request, { actor: found.actor, identity, installation: caller?.installation, session: caller?.session })
  if (!to.bucket) return new Response('this app takes no attachments', { status: 404 })
  return file(
    request,
    {
      actor: found.actor as unknown as { attachment(asked: Asked): Promise<Answered> },
      bucket: to.bucket,
      identity,
      session: caller?.session,
    },
    found.path,
  )
}
