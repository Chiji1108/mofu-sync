import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { heard, hex, plain } from './host.ts'
import { exchangeType, frame, frames } from '@mofu-sync/definition/exchange'
import { fromActor } from '@mofu-sync/definition/wire'
import type { FromDevice, Hello } from '@mofu-sync/server'

// Attachments from one end to the other, in workerd with the R2 that Miniflare runs: a device asks on its socket, sends the parts
// and completes over HTTP through `routeSync`, and others read. The rules are the core's, and are checked there.

const MiB = 1024 ** 2
const script = buildSync({
  entryPoints: [new URL('./files.ts', import.meta.url).pathname],
  bundle: true,
  format: 'esm',
  write: false,
  external: ['cloudflare:workers'],
  target: 'es2024',
}).outputFiles[0]!.text
const start = async () => {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script,
      compatibilityDate: '2026-12-01',
      r2Buckets: ['FILES'],
      durableObjects: { ROOMS: { className: 'Room', useSQLite: true } },
    }),
  )
  const at = (await mf.ready).host
  const run = async (what: string) => (await fetch(`http://${at}/do/${what}`)).json() as Promise<any>
  const objects = async () => (await fetch(`http://${at}/objects`)).json() as Promise<{ key: string; size: number }[]>
  return { mf, at, run, objects, digest: (await run('digest')) as string }
}
type Server = Awaited<ReturnType<typeof start>>

/** A device, as little of one as these tests need: a socket it says things on, and what it was told. */
class Device {
  got: any[] = []
  private waiting: (() => void)[] = []
  private batch = 0
  ws!: WebSocket
  readonly files: string
  private s: Server
  readonly identity: string
  constructor(s: Server, identity: string) {
    this.s = s
    this.identity = identity
    this.files = `http://${s.at}/sync/room/one/attachments`
  }
  async connect() {
    this.ws = new WebSocket(`ws://${this.s.at}/sync/room/one?as=${this.identity}`)
    this.ws.binaryType = 'arraybuffer'
    this.ws.addEventListener('message', (e) => {
      this.got.push(heard(e))
      for (const done of this.waiting.splice(0)) done()
    })
    await new Promise((open) => this.ws.addEventListener('open', open))
    this.ws.send(
      plain.fromDevice({
        type: 'hello',
        contract: this.s.digest,
        client: `client of ${this.identity}`,
        account: this.identity,
        actor: null,
        cursor: null,
        syncedIdentity: null,
      }),
    )
    await this.told((m) => m.type === 'changes' || m.type === 'refused')
    return this
  }
  /** The first message from here on that is one of these. */
  async told(which: (m: any) => boolean, from = 0): Promise<any> {
    for (;;) {
      const found = this.got.slice(from).find(which)
      if (found) return found
      await new Promise<void>((done) => this.waiting.push(done))
    }
  }
  async attach(id: string, size: number, type = 'image/png') {
    const from = this.got.length
    this.ws.send(plain.fromDevice({ type: 'attach', id, size, mediaType: type }))
    const { type: _, id: __, ...answer } = await this.told((m) => m.type === 'attached' && m.id === id, from)
    return answer
  }
  async insert(key: string, file: object) {
    const from = this.got.length
    this.ws.send(
      plain.fromDevice({
        type: 'push',
        batch: ++this.batch,
        ops: [
          {
            seq: 1,
            table: 'files',
            key: [key],
            gen: hex(key),
            kind: 'insert',
            values: { id: key, file: JSON.stringify(file) },
            seen: 0,
          },
        ],
      }),
    )
    const [, result, reason] = (await this.told((m) => m.type === 'changes' && m.results, from)).results[0]
    return reason ? `${result}: ${reason}` : result
  }
  as = (path: string) => `${this.files}/${path}?as=${this.identity}`
  put = (id: string, upload: string, part: number, body: Uint8Array) =>
    fetch(this.as(`${id}/${upload}/${part}`), { method: 'PUT', body })
  complete = (id: string, upload: string, marks: unknown) =>
    fetch(this.as(`${id}/${upload}`), { method: 'POST', body: JSON.stringify(marks) })
  read = (id: string, headers: Record<string, string> = {}, method = 'GET') => fetch(this.as(id), { method, headers })
}

const id = (n: number) => n.toString(16).padStart(32, '0')
/** Bytes that say where in the file they are. */
const bytes = (length: number) => Uint8Array.from({ length }, (_, i) => (i * 7 + (i >> 8)) % 251)
const PART = 8 * MiB

test('an HTTPS visit waits for the first R2 grant even when the welcome has already drained', async (t) => {
  const s = await start()
  t.after(() => s.mf.dispose())
  const visit = async (...messages: FromDevice[]) => {
    const response = await fetch(`http://${s.at}/sync/room/one?as=ann`, {
      method: 'POST',
      headers: { 'content-type': exchangeType },
      body: new Blob(messages.map((m) => frame(plain.fromDevice(m)))),
    })
    assert.equal(response.status, 200)
    const result = []
    for await (const bytes of frames(response.body!)) result.push(fromActor(bytes))
    return result
  }
  const hello: Hello = {
    type: 'hello',
    contract: s.digest,
    client: 'watch',
    account: 'ann',
    actor: null,
    cursor: null,
    syncedIdentity: null,
  }
  const [welcome] = await visit(hello)
  assert.equal(welcome?.type, 'welcome')
  const resume = { ...hello, actor: welcome.actor, cursor: welcome.version, syncedIdentity: welcome.identity }
  const command = { type: 'attach', id: id(1), size: 100, mediaType: 'text/plain' } as const
  const answer = (await visit(resume, command)).at(-1)
  assert.equal(answer?.type, 'attached')
  assert.ok('upload' in answer)
  assert.equal(answer.id, command.id)
  assert.deepEqual((await visit(resume, command)).at(-1), answer)
  assert.equal((await s.run('attachments')).length, 1)
})

test('a file of three parts is sent, completed, referenced and read, whole and in ranges, by whoever a row shows it to', async (t) => {
  const s = await start()
  t.after(() => s.mf.dispose())
  const ann = await new Device(s, 'ann').connect()
  const bob = await new Device(s, 'bob').connect()
  const content = bytes(2 * PART + 5)
  const reference = { id: id(1), size: content.length, type: 'image/png', name: 'a.png' }

  const { upload } = await ann.attach(id(1), content.length)
  assert.match(upload, /^[0-9a-f]{32}$/)
  // The row does not wait for the bytes: bob is sent it, asks, and is told they are not there yet.
  assert.equal(await ann.insert('a', reference), 'applied')
  await bob.told((m) => m.type === 'changes' && m.changes.some((c: any) => c.key[0] === 'a'))
  assert.equal((await bob.read(id(1))).status, 409)

  const marks: string[] = []
  for (const [i, from] of [0, PART, 2 * PART].entries()) {
    const answer = await ann.put(id(1), upload, i + 1, content.subarray(from, from + PART))
    assert.equal(answer.status, 204)
    marks.push(answer.headers.get('etag')!)
  }
  assert.ok(marks.every((mark) => /^".+"$/.test(mark)))
  // A part that is not as long as it is, one that is not of the upload, and marks that are not all of them.
  assert.equal((await ann.put(id(1), upload, 3, content.subarray(0, 6))).status, 400)
  assert.equal((await ann.put(id(1), upload, 4, content.subarray(0, 5))).status, 400)
  assert.equal((await ann.put(id(1), id(9), 1, content.subarray(0, PART))).status, 409)
  assert.equal((await bob.put(id(1), upload, 1, content.subarray(0, PART))).status, 404)
  assert.equal((await ann.complete(id(1), upload, marks.slice(0, 2))).status, 400)
  assert.equal((await ann.complete(id(1), upload, 'not marks')).status, 400)

  const from = bob.got.length
  assert.equal((await ann.complete(id(1), upload, marks)).status, 204)
  assert.deepEqual(await bob.told((m) => m.type === 'stored', from), { type: 'stored', id: id(1) })
  assert.deepEqual(await ann.attach(id(1), content.length), { stored: true })
  assert.deepEqual(await s.objects(), [{ key: upload, size: content.length }])
  // Stored, it takes no more.
  assert.equal((await ann.put(id(1), upload, 1, content.subarray(0, PART))).status, 409)
  assert.equal((await ann.complete(id(1), upload, marks)).status, 409)

  const whole = await bob.read(id(1))
  assert.equal(whole.status, 200)
  assert.deepEqual(new Uint8Array(await whole.arrayBuffer()), content)
  assert.deepEqual(
    Object.fromEntries(
      [
        'content-type',
        'content-length',
        'x-content-type-options',
        'content-security-policy',
        'cache-control',
        'cross-origin-resource-policy',
        'accept-ranges',
      ].map((h) => [h, whole.headers.get(h)]),
    ),
    {
      'content-type': 'image/png',
      'content-length': String(content.length),
      'x-content-type-options': 'nosniff',
      'content-security-policy': "sandbox; default-src 'none'",
      'cache-control': 'private, no-cache',
      'cross-origin-resource-policy': 'same-site',
      'accept-ranges': 'bytes',
    },
  )
  const etag = whole.headers.get('etag')!
  assert.match(etag, /^".+"$/)

  const range = await bob.read(id(1), { range: `bytes=${PART - 2}-${PART + 2}` })
  assert.equal(range.status, 206)
  assert.equal(range.headers.get('content-range'), `bytes ${PART - 2}-${PART + 2}/${content.length}`)
  assert.deepEqual(new Uint8Array(await range.arrayBuffer()), content.subarray(PART - 2, PART + 3))
  const tail = await bob.read(id(1), { range: 'bytes=-5' })
  assert.equal(tail.status, 206)
  assert.deepEqual(new Uint8Array(await tail.arrayBuffer()), content.subarray(content.length - 5))
  // What a browser's cache asks once it holds a part: the range, if the object is still the one it has.
  const held = await bob.read(id(1), { range: 'bytes=3-7', 'if-range': etag })
  assert.equal(held.status, 206)
  assert.deepEqual(new Uint8Array(await held.arrayBuffer()), content.subarray(3, 8))
  const other = await bob.read(id(1), { range: 'bytes=3-7', 'if-range': '"another"' })
  assert.equal(other.status, 200)
  assert.deepEqual(new Uint8Array(await other.arrayBuffer()), content)
  const past = await bob.read(id(1), { range: `bytes=${content.length}-` })
  assert.equal(past.status, 416)
  assert.equal(past.headers.get('content-range'), `bytes */${content.length}`)

  assert.equal((await bob.read(id(1), { 'if-none-match': etag })).status, 304)
  const head = await bob.read(id(1), {}, 'HEAD')
  assert.equal(head.status, 200)
  assert.equal(head.headers.get('content-length'), String(content.length))
  assert.equal(head.headers.get('etag'), etag)
  assert.equal((await bob.read(id(1), { 'if-none-match': etag }, 'HEAD')).status, 304)
  assert.equal((await fetch(ann.as(id(1)), { method: 'DELETE' })).status, 405)
})

test('an id alone reads nothing: not for one no row shows it to, one who may not connect, or nobody', async (t) => {
  const s = await start()
  t.after(() => s.mf.dispose())
  const ann = await new Device(s, 'ann').connect()
  const bob = await new Device(s, 'bob').connect()
  const rob = await new Device(s, 'rob').connect()
  const content = bytes(100)
  const { upload } = await ann.attach(id(2), 100, 'text/html')
  const mark = (await ann.put(id(2), upload, 1, content)).headers.get('etag')
  assert.equal((await ann.complete(id(2), upload, [mark])).status, 204)
  // Whose it is reads it before any row has it.
  assert.equal((await ann.read(id(2))).status, 200)
  assert.equal(await ann.insert('private a', { id: id(2), size: 100, type: 'text/html' }), 'applied')
  assert.equal((await bob.read(id(2))).status, 404)
  assert.equal((await bob.read(id(7))).status, 404)
  assert.equal((await bob.read('nothing')).status, 404)
  assert.equal(await bob.insert('b', { id: id(2), size: 100, type: 'text/html' }), 'rejected: no such attachment')
  // One who may only read is granted nothing, and sends nothing.
  assert.deepEqual(await rob.attach(id(3), 100), { refused: 'too large' })
  assert.equal((await rob.put(id(2), upload, 1, content)).status, 403)
  assert.equal((await fetch(`${ann.files}/${id(2)}?as=eve`)).status, 403)
  assert.equal((await fetch(`${ann.files}/${id(2)}`)).status, 401)
  assert.equal((await fetch(`${ann.files}/${id(2)}?as=ann`, { headers: { origin: 'https://elsewhere.example' } })).status, 403)
  assert.deepEqual(await ann.attach(id(4), 20 * MiB + 1), { refused: 'too large' })
  // Malformed path segments fail before looking up a file or a session.
  for (const bad of ['%zz', '%00', '%ff'])
    assert.equal((await fetch(`${ann.files}/${bad}?as=ann`)).status, 400)
})

test('an upload storage has ended is begun again under another name, and what was under the first is deleted in its time', async (t) => {
  const s = await start()
  t.after(() => s.mf.dispose())
  const ann = await new Device(s, 'ann').connect()
  const content = bytes(50)
  const { upload } = await ann.attach(id(5), 50)
  const [held] = await s.run('attachments')
  assert.equal(held.name, upload)
  // As storage does to one left open for seven days.
  await ((await s.mf.getR2Bucket('FILES')) as unknown as R2Bucket).resumeMultipartUpload(held.name, held.upload).abort()
  assert.equal((await ann.put(id(5), upload, 1, content)).status, 409)
  const again = await ann.attach(id(5), 50)
  assert.notEqual(again.upload, upload)
  assert.deepEqual(await s.run('released'), [upload])
  const mark = (await ann.put(id(5), again.upload, 1, content)).headers.get('etag')
  assert.equal((await ann.complete(id(5), again.upload, [mark])).status, 204)
  assert.deepEqual(await s.objects(), [{ key: again.upload, size: 50 }])

  // No row references it: it is released after its time, and its object deleted after a time of its own.
  await s.run('age')
  await s.run('alarm')
  assert.deepEqual(await s.run('attachments'), [])
  assert.deepEqual(await s.run('released'), [again.upload])
  assert.deepEqual(await s.objects(), [{ key: again.upload, size: 50 }])
  assert.equal((await ann.read(id(5))).status, 404)
  await s.run('age')
  await s.run('alarm')
  assert.deepEqual(await s.run('released'), [])
  assert.deepEqual(await s.objects(), [])
})

test('an actor that ends takes its objects with it', async (t) => {
  const s = await start()
  t.after(() => s.mf.dispose())
  const ann = await new Device(s, 'ann').connect()
  const content = bytes(30)
  const { upload } = await ann.attach(id(6), 30)
  const mark = (await ann.put(id(6), upload, 1, content)).headers.get('etag')
  assert.equal((await ann.complete(id(6), upload, [mark])).status, 204)
  assert.equal(await ann.insert('a', { id: id(6), size: 30, type: 'image/png' }), 'applied')
  await ann.attach(id(7), 30)
  assert.equal((await s.objects()).length, 1)
  await s.run('destroy')
  for (let i = 0; (await s.objects()).length > 0; i++) {
    assert.ok(i < 200, 'the objects were not deleted')
    await new Promise((r) => setTimeout(r, 25))
  }
  assert.equal((await ann.read(id(6))).status, 404)
})
