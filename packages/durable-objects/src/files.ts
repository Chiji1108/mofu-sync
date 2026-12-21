// The bytes of attachments, beside the actor: R2 as the core asks for storage, and what the Worker does with a request for a file.
// The actor is asked first, and no byte passes through it (website/content/docs/spec/(protocol)/attachments.md).

import type { Session } from './session.ts'
import type { Status, Storage } from '@mofu-sync/server'

/** R2 says why it refused with a number at the end of the message. These say that the upload is not there, or not of the parts named. */
const refused = (e: unknown, ...codes: number[]) => codes.some((code) => String((e as Error)?.message).endsWith(`(${code})`))
const NO_UPLOAD = 10024
const NOT_ITS_PARTS = [10025, 10048, 10011]
const NO_RANGE = 10039

/** A bucket of R2, as the actor asks storage. An error that is none of R2's refusals is storage not answering. */
export const r2 = (bucket: R2Bucket): Storage => ({
  begin: async (name) => (await bucket.createMultipartUpload(name)).uploadId,
  async complete(name, upload, marks) {
    try {
      // A mark is the part's ETag as the device was sent it, in quotes.
      return (
        await bucket
          .resumeMultipartUpload(name, upload)
          .complete(marks.map((mark, i) => ({ partNumber: i + 1, etag: mark.replace(/^"|"$/g, '') })))
      ).size
    } catch (e) {
      if (refused(e, NO_UPLOAD, ...NOT_ITS_PARTS)) return undefined
      throw e
    }
  },
  async abort(name, upload) {
    try {
      await bucket.resumeMultipartUpload(name, upload).abort()
    } catch (e) {
      if (!refused(e, NO_UPLOAD)) throw e
    }
  },
  size: async (name) => (await bucket.head(name))?.size,
  async delete(names) {
    // As many at a time as R2 takes.
    for (let i = 0; i < names.length; i += 1000) await bucket.delete(names.slice(i, i + 1000))
  },
})

/** What the Worker asks the actor before it touches the bucket, and tells it where storage has no such upload. */
export type Asked = { session?: Session; identity: string; id: string } & (
  | { ask: 'part'; upload: string; part: number; length: number }
  | { ask: 'complete'; upload: string; marks: unknown }
  | { ask: 'gone'; upload: string }
  | { ask: 'read' }
)
export type Answered = 401 | Status | { name: string; upload: string } | { name: string; type: string; size: number }
type Actor = { attachment(asked: Asked): Promise<Answered> }

const answer = (status: number, headers?: HeadersInit) => new Response(null, { status, headers })

/**
 * A request for an attachment: a part sent (`PUT`, with the upload and the part's number), an upload completed (`POST`, with the
 * upload), or the bytes read (`GET`, `HEAD`). `path` is what follows `attachments/` in the address.
 */
export async function file(
  request: Request,
  to: { actor: Actor; bucket: R2Bucket; identity: string | null; session?: Session },
  [id = '', upload = '', part]: string[],
): Promise<Response> {
  if (to.identity === null) return answer(401)
  const { actor, bucket, identity } = to
  try {
    if (request.method === 'PUT') {
      const number = Number(part)
      const may = await actor.attachment({
        session: to.session,
        ask: 'part',
        identity,
        id,
        upload,
        part: number,
        length: Number(request.headers.get('content-length') ?? NaN),
      })
      if (typeof may === 'number' || !('upload' in may)) {
        // The part is read to its end all the same: a device that is still sending when the answer comes may see only a connection that broke.
        await request.body?.pipeTo(new WritableStream()).catch(() => {})
        return answer(may as Status)
      }
      try {
        const { etag } = await bucket.resumeMultipartUpload(may.name, may.upload).uploadPart(number, request.body!)
        return answer(204, { etag: `"${etag}"` })
      } catch (e) {
        if (!refused(e, NO_UPLOAD)) throw e
        await actor.attachment({ session: to.session, ask: 'gone', identity, id, upload })
        return answer(409)
      }
    }
    if (request.method === 'POST') {
      const marks = await request.json().catch(() => undefined)
      return answer((await actor.attachment({ session: to.session, ask: 'complete', identity, id, upload, marks })) as Status)
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return answer(405, { allow: 'GET, HEAD, PUT, POST' })

    const where = await actor.attachment({ session: to.session, ask: 'read', identity, id })
    if (typeof where === 'number' || !('type' in where)) return answer(where as Status)
    // Whatever a device sent, from the app's own site: taken for the type it was said to be and for no other, and run as nothing.
    const headers = new Headers({
      'content-type': 'application/octet-stream',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "sandbox; default-src 'none'",
      'cache-control': 'private, no-cache',
      'cross-origin-resource-policy': 'same-site',
      'accept-ranges': 'bytes',
    })
    try {
      if (where.type) headers.set('content-type', where.type)
    } catch {
      // Not a type a header can say.
    }
    if (request.method === 'HEAD') {
      const object = await bucket.head(where.name)
      if (!object) return answer(404)
      headers.set('etag', object.httpEtag)
      if (request.headers.get('if-none-match') === object.httpEtag) return answer(304, headers)
      headers.set('content-length', String(object.size))
      return answer(200, headers)
    }
    const outside = answer(416, { 'content-range': `bytes */${where.size}` })
    // A range that begins past the end is said here: the actor knows how long the attachment is.
    if (Number(/^bytes=(\d+)-/.exec(request.headers.get('range') ?? '')?.[1] ?? 0) >= where.size) return outside
    let object: R2ObjectBody | R2Object | null
    try {
      object = await bucket.get(where.name, { onlyIf: request.headers, range: request.headers })
      // `If-Range`: the range is meant for the object the caller holds a part of. A browser's cache says so with every
      // range once it has one part, so a video is sought by it. Of another object the whole is given, and there is no
      // other: an attachment's bytes never change. A date is no name of ours.
      const held = request.headers.get('if-range')
      if (object && 'body' in object && held !== null && held !== object.httpEtag) {
        await object.body.cancel()
        object = await bucket.get(where.name)
      }
    } catch (e) {
      // Any other that R2 cannot give.
      if (!refused(e, NO_RANGE)) throw e
      return outside
    }
    if (!object) return answer(404)
    headers.set('etag', object.httpEtag)
    // The caller has them, or asked for another object than this.
    if (!('body' in object)) return answer(request.headers.has('if-none-match') ? 304 : 412, headers)
    const given = object.range as { offset?: number; length?: number } | undefined
    const partial = given?.offset !== undefined && given.length !== undefined && given.length < object.size
    if (partial) headers.set('content-range', `bytes ${given.offset}-${given.offset! + given.length! - 1}/${object.size}`)
    return new Response(object.body, { status: partial ? 206 : 200, headers })
  } catch (e) {
    // Storage, or the actor, did not answer: nothing was refused, and the device asks again.
    console.error('mofu: a request for an attachment was not answered', e)
    return answer(503)
  }
}
