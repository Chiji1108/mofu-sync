import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { buildSync } from 'esbuild'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import type { Definition, Reference } from '@mofu-sync/definition'
import { fromActor, fromDevice } from '@mofu-sync/definition/wire'
import { sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { until } from '../../durable-objects/test/host.ts'
import type { AttachmentLocation, Files } from '../src/index.ts'
import type { Transactions } from '../src/device.ts'
import { mofu, PendingChangesError, type Mofu } from '../src/mofu.ts'
import { nodeDatabase } from './node.ts'

// The client's attachments against a sync actor in workerd, with the R2 that Miniflare runs (packages/durable-objects/test/files.ts):
// a file made on one device is sent in parts beside its row, and read on another.

// Node has no window to hear of a network.
const window = new EventTarget()
Object.assign(globalThis, { addEventListener: window.addEventListener.bind(window), removeEventListener: window.removeEventListener.bind(window), dispatchEvent: window.dispatchEvent.bind(window) })

const MiB = 1024 ** 2
const script = buildSync({ entryPoints: [new URL('../../durable-objects/test/files.ts', import.meta.url).pathname], bundle: true, format: 'esm', write: false, external: ['cloudflare:workers'], target: 'es2024' }).outputFiles[0]!.text
const files = sqliteTable('files', { id: text().primaryKey(), file: text({ mode: 'json' }).$type<Reference>().notNull(), room: text() })

const start = async (t: { after(fn: () => unknown): void }) => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script, compatibilityDate: '2026-12-01', r2Buckets: ['FILES'], durableObjects: { ROOMS: { className: 'Room', useSQLite: true } } }))
  const at = (await mf.ready).host
  const phones: Phone[] = []
  t.after(async () => {
    for (const p of phones) p.sync?.close()
    await mf.dispose()
  })
  const run = async (what: string) => (await fetch(`http://${at}/do/${what}`)).json() as Promise<any>
  const definition = (await run('definition')) as Definition
  return { at, run, definition, phone: (identity: string, room?: number) => new Phone({ at, definition }, identity, room, phones).open() }
}

/** A device's store, in memory. */
class Store implements Files {
  kept = new Map<string, { file: Blob; read: Date }>()
  maxBytes?: number
  private clock = 0
  constructor(maxBytes?: number) {
    this.maxBytes = maxBytes
  }
  async write(id: string, file: Blob) {
    this.kept.set(id, { file, read: new Date(++this.clock) })
  }
  async read(id: string) {
    const held = this.kept.get(id)
    if (held) held.read = new Date(++this.clock)
    return held?.file ?? null
  }
  async remove(id: string) {
    this.kept.delete(id)
  }
  async list() {
    return [...this.kept].map(([id, { file, read }]) => ({ id, size: file.size, read }))
  }
}

/** An app on a device, with its database, its store and what it asked of the server. */
class Phone {
  db = new DatabaseSync(':memory:')
  sync!: Mofu
  store: Store
  failed: any[] = []
  /** The requests for attachments it made, as `PUT 1`, `POST`, `GET`. */
  asked: string[] = []
  /** What was said on its sockets, each way. */
  said: string[] = []
  /** What a request does in place of reaching the server, once. */
  next?: (what: string) => void
  private heard = new Set<() => void>()
  private server: { at: string; definition: Definition }
  readonly identity: string
  constructor(server: { at: string; definition: Definition }, identity: string, room: number | undefined, all: Phone[]) {
    this.server = server
    this.identity = identity
    this.store = new Store(room)
    this.db.exec('create table files (id text primary key not null, file text not null, room text)')
    all.push(this)
  }
  private told({ transaction }: Transactions): Transactions {
    const written = () => this.db.prepare('select total_changes() as n').get()!.n
    return { transaction: async <T>(body: Parameters<typeof transaction<T>>[0]) => {
      const before = written()
      const made = await transaction(body)
      if (written() !== before) for (const l of this.heard) setImmediate(l)
      return made
    } }
  }
  async open() {
    const { at, definition } = this.server
    this.sync = (await mofu({
      identity: this.identity,
      database: { ...this.told(nodeDatabase(() => this.db)), committed: (l) => (this.heard.add(l), () => void this.heard.delete(l)), alone: (run) => run() },
      schema: { files }, definitions: [definition], server: `http://${at}/sync`, attachments: this.store,
    }, {
      timing: { linger: 0, look: 100 },
      socket: (url, protocols) => {
        const ws = new WebSocket(`${url}?as=${this.identity}`, protocols)
        ws.addEventListener('message', (e) => this.said.push(`< ${fromActor(new Uint8Array(e.data as ArrayBuffer)).type}`))
        const send = ws.send.bind(ws)
        ws.send = (data) => (this.said.push(`> ${fromDevice(data as Uint8Array).type}`), send(data))
        return ws
      },
      fetch: async (url, init) => {
        const [, part] = /attachments\/[0-9a-f]+\/[0-9a-f]+\/(\d+)$/.exec(url) ?? []
        const what = part ? `${init.method} ${part}` : init.method ?? 'GET'
        this.asked.push(what)
        const next = this.next
        this.next = undefined
        next?.(what)
        return fetch(`${url}?as=${this.identity}`, init)
      },
    })) as unknown as Mofu
    this.sync.onFailedChange((f) => void this.failed.push(f))
    return this
  }
  get room() {
    return this.sync.actor(this.server.definition, 'one')
  }
  /** A row with a file, written as an app writes. */
  write(id: string, file: Reference<any>) {
    this.db.prepare(`insert into files (id, file, room) values (?, ?, 'one')`).run(id, JSON.stringify(file))
    for (const l of this.heard) l()
  }
  get rows() {
    return this.db.prepare('select id from files order by id').all().map((r) => r.id as string)
  }
  get uploads() {
    return this.room.attachments.uploads
  }
  /** Where an attachment is, as the app is told it from now on. */
  where(reference: Reference<any>) {
    const live = this.room.attachments.location(reference)
    const seen: (AttachmentLocation['at'] | undefined)[] = []
    live.subscribe(() => seen.push(live.current?.at))
    return { seen, get now() { return live.current?.at } }
  }
}

/** Bytes that say where in the file they are. */
const bytes = (length: number) => Uint8Array.from({ length }, (_, i) => (i * 7 + (i >> 8)) % 251)
const blob = (length: number, type = 'image/png') => new Blob([bytes(length)], { type })
const same = async (file: Blob, length: number) => assert.deepEqual(new Uint8Array(await file.arrayBuffer()), bytes(length))

test('a file made on one device is sent in parts beside its row, and another device is told when it is there and reads it', async (t) => {
  const s = await start(t)
  const ann = await s.phone('ann')
  const bob = await s.phone('bob')
  bob.room.hold()
  await until('bob is synced', () => bob.room.connection.current === 'synced')
  ann.uploads.subscribe(() => {})

  // Made with nobody to send it to: it is in the store, and nothing waits for the server.
  const size = 2 * 8 * MiB + 5
  const reference = await ann.room.attachments.create(new File([bytes(size)], 'a.png', { type: 'image/png' }), { meta: { width: 3 } })
  assert.deepEqual({ ...reference, id: '' }, { id: '', size, type: 'image/png', name: 'a.png', meta: { width: 3 } })
  assert.match(reference.id, /^[0-9a-f]{32}$/)
  const mine = ann.where(reference)
  await until('ann has it', () => mine.now === 'device')
  const theirs = bob.where(reference)
  await until('bob may not know of it', () => theirs.now === 'unavailable')

  ann.write('a', reference)
  await until('bob has the row', () => bob.rows.includes('a'))
  await until('it is stored', () => ann.uploads.current.length === 0 && (theirs.now === 'server' || theirs.now === 'pending'))
  await until('bob is told', () => theirs.now === 'server')
  assert.deepEqual(ann.asked.filter((a) => a !== 'HEAD'), ['PUT 1', 'PUT 2', 'PUT 3', 'POST'])
  assert.deepEqual(ann.failed, [])
  // The batch with the row was not sent before the actor had answered for the file.
  assert.ok(ann.said.indexOf('> attach') < ann.said.indexOf('< attached') && ann.said.indexOf('< attached') < ann.said.indexOf('> push'), ann.said.join(' '))

  const got = await bob.room.attachments.download(reference)
  await same(got, size)
  assert.equal(got.type, 'image/png')
  await until('bob has it', () => theirs.now === 'device')
  // Here, it is not asked for again.
  const asked = bob.asked.length
  await same(await bob.room.attachments.download(reference), size)
  assert.equal(bob.asked.length, asked)
})

test('an upload goes on after a break from the part it had reached, and a batch waits only for the actor\'s word', async (t) => {
  const s = await start(t)
  const ann = await s.phone('ann')
  ann.uploads.subscribe(() => {})
  const size = 2 * 8 * MiB + 5
  const reference = await ann.room.attachments.create(blob(size))
  // The second part does not arrive: the network is gone, and the socket with it.
  let broke = false
  const cut = (what: string) => {
    if (what !== 'PUT 2') return void (ann.next = cut)
    broke = true
    throw new TypeError('fetch failed')
  }
  ann.next = cut
  ann.write('a', reference)
  await until('it broke', () => broke)
  // The row did not wait for the bytes.
  await ann.room.waitForPendingWrites()
  assert.deepEqual(ann.uploads.current, [{ id: reference.id, size, sent: 8 * MiB }])
  await until('it is stored', () => ann.uploads.current.length === 0, 20_000)
  assert.deepEqual(ann.asked.filter((a) => a !== 'HEAD'), ['PUT 1', 'PUT 2', 'PUT 2', 'PUT 3', 'POST'])
  assert.deepEqual(await s.run('attachments').then((all: any[]) => all.map((a) => a.state)), ['stored'])
})

test('a file the server will not take is said to be rejected, and the write that references it comes back', async (t) => {
  const s = await start(t)
  const ann = await s.phone('ann')
  ann.uploads.subscribe(() => {})
  const reference = await ann.room.attachments.create(blob(20 * MiB + 1))
  ann.write('big', reference)
  await until('the write came back', () => ann.failed.length === 1)
  assert.equal(ann.failed[0].failure.kind, 'rejected')
  assert.deepEqual(ann.uploads.current, [{ id: reference.id, size: 20 * MiB + 1, sent: 0, rejected: 'tooLarge' }])
  // It is not removed from the store, and the actor's rows are not let go of without saying so.
  assert.ok(ann.store.kept.has(reference.id))
  await assert.rejects(ann.room.removeFromDevice(), (e) => e instanceof PendingChangesError && e.uploads && !e.writes)
  await ann.room.removeFromDevice({ discardChanges: true })
  assert.equal(ann.store.kept.size, 0)
  await assert.rejects(ann.room.attachments.create(blob(0)), /not empty/)
})

test('a store with little room lets go of the oldest the server has, and never of one it has not', async (t) => {
  const s = await start(t)
  const ann = await s.phone('ann', 250)
  ann.uploads.subscribe(() => {})
  const first = await ann.room.attachments.create(blob(100))
  const second = await ann.room.attachments.create(blob(100))
  // Over what it may hold, and neither is stored: both stay.
  const third = await ann.room.attachments.create(blob(100))
  assert.equal(ann.store.kept.size, 3)
  ann.write('a', first)
  ann.write('b', second)
  ann.write('c', third)
  await until('all are stored', () => ann.uploads.current.length === 0)
  await ann.room.waitForPendingWrites()
  // Stored, the oldest left at once.
  assert.deepEqual([...ann.store.kept.keys()].sort(), [second.id, third.id].sort())
  const fourth = await ann.room.attachments.create(blob(100))
  assert.deepEqual([...ann.store.kept.keys()].sort(), [third.id, fourth.id].sort())
  // What left is read from the server again.
  await same(await ann.room.attachments.download(first), 100)
  assert.ok(ann.store.kept.has(first.id))
})
