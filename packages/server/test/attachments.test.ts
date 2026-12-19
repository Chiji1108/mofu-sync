import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Core, partBytes, type Changes, type Connection, type Operation, type Options, type Storage } from '../src/index.ts'
import { nodeSql } from './node.ts'

// What the core does with attachments that their model has no word for: what a reference is, how large an attachment and a part
// may be, who may only read, storage that does not answer or stores another size, two things asked of one upload at once, and a row
// deleted with the one it follows. That the rules are the model's is checked beside it, in attachments-beside.test.ts.

const text = (name: string, more: object = {}) => ({ name, type: 'text' as const, nullable: false, representation: 'value' as const, ...more })
const manifest = {
  actor: 'workspace',
  tables: [
    { name: 'messages', key: ['id'], paged: false, columns: [text('id')] },
    { name: 'files', key: ['id'], paged: false, columns: [text('id'), text('message'), text('file', { attachment: true }), text('poster', { attachment: true, nullable: true })], parent: { table: 'messages', by: ['message'] } },
  ],
}
const id = (n: number) => n.toString(16).padStart(32, '0')
const ref = (n: number, size = 10, more: object = {}) => JSON.stringify({ id: id(n), size, type: 'image/png', ...more })

/** Storage in memory: uploads begun, and objects by their size. */
class Memory implements Storage {
  uploads = new Set<string>()
  objects = new Map<string, number>()
  deleted: string[] = []
  /** What it does in place of answering, once. */
  next?: () => Promise<never> | void
  private async turn() {
    const next = this.next
    this.next = undefined
    await next?.()
  }
  async begin(name: string) {
    await this.turn()
    this.uploads.add(name)
    return `upload ${name}`
  }
  async complete(name: string, _upload: string, marks: string[]) {
    await this.turn()
    if (!this.uploads.delete(name)) return undefined
    const size = marks.reduce((sum, mark) => sum + Number(mark), 0)
    this.objects.set(name, size)
    return size
  }
  async abort(name: string) {
    this.uploads.delete(name)
  }
  async size(name: string) {
    return this.objects.get(name)
  }
  async delete(names: string[]) {
    this.deleted.push(...names)
    for (const name of names) this.objects.delete(name)
  }
}
const down = () => Promise.reject(new Error('storage is down'))

const make = (options: Partial<Options> & { taken?: false } = {}) => {
  const db = new DatabaseSync(':memory:')
  db.exec('create table messages (id text primary key not null); create table files (id text primary key not null, message text not null, file text not null, poster text)')
  const storage = new Memory()
  const failed: unknown[] = []
  let now = 0
  let names = 0
  const { taken, ...rest } = options
  const core = new Core({
    sql: nodeSql(db),
    manifest,
    newActorId: () => 'actor',
    now: () => now,
    failed: (e) => void failed.push(e),
    ...(taken !== false && { attachments: { maxBytes: 3 * partBytes, storage, newName: () => `n${names++}` } }),
    ...rest,
  })
  core.start()
  const sockets = new Map<string, Connection & { got: any[]; closed: boolean }>()
  const socket = (identity: string) => {
    if (!sockets.has(identity)) {
      const s = { client: `c-${identity}`, identity, place: null, got: [] as any[], closed: false, send: (m: object) => void s.got.push(JSON.parse(JSON.stringify(m))), close: () => void (s.closed = true) }
      sockets.set(identity, s)
      core.hello(s, { type: 'hello', contract: '', client: s.client, account: identity, actor: null, cursor: null, syncedIdentity: null })
    }
    return sockets.get(identity)!
  }
  let batch = 0
  let gen = 0
  const push = (identity: string, op: Record<string, unknown>) => {
    const s = socket(identity)
    s.got.length = 0
    core.push(s, { type: 'push', batch: ++batch, ops: [{ seq: 1, gen: `g${gen++}`, seen: 0, ...op } as unknown as Operation] })
    const [, result, reason] = (s.got.find((m) => m.type === 'changes' && m.results) as Changes).results![0]!
    return reason ? `${result}: ${reason}` : result
  }
  const attach = async (identity: string, n: number, size = 10) => {
    const s = socket(identity)
    s.got.length = 0
    await core.attach(s, { type: 'attach', id: id(n), size, mediaType: 'image/png' })
    const { type: _, id: __, ...answer } = s.got.find((m) => m.type === 'attached') ?? {}
    return answer
  }
  /** Granted, and stored from one part. */
  const stored = async (identity: string, n: number, size = 10) => {
    const { upload } = await attach(identity, n, size)
    assert.equal(await core.attachments!.complete(identity, id(n), upload, [String(size)]), 204)
  }
  const file = (key: string, n: number, more: object = {}) => ({ table: 'files', key: [key], kind: 'insert', parent: 'm', values: { id: key, message: 'm', file: ref(n), ...more } })
  core.insert('messages', { id: 'm' }, 'm')
  return { db, core, storage, failed, socket, push, attach, stored, file, at: (t: number) => (now = t), attachments: core.attachments! }
}

test('a reference is taken only as the object it is: no other member, no id that is not one, no size that is none, and not over 4,096 bytes', async () => {
  const { push, stored, file } = make()
  await stored('ann', 1)
  const insert = (key: string, value: string) => push('ann', { ...file(key, 1), values: { id: key, message: 'm', file: value } })
  assert.equal(insert('a', ref(1, 10, { name: 'a.png', meta: { width: 3 } })), 'applied')
  assert.equal(insert('b', ref(1, 10, { other: 1 })), 'rejected: not a reference to an attachment')
  assert.equal(insert('c', 'not json'), 'rejected: not a reference to an attachment')
  assert.equal(insert('d', JSON.stringify([ref(1)])), 'rejected: not a reference to an attachment')
  assert.equal(insert('e', JSON.stringify({ id: 'ABC', size: 10, type: 'x' })), 'rejected: not a reference to an attachment')
  assert.equal(insert('f', JSON.stringify({ id: id(1), size: 0, type: 'x' })), 'rejected: not a reference to an attachment')
  assert.equal(insert('g', JSON.stringify({ id: id(1), size: 10 })), 'rejected: not a reference to an attachment')
  assert.equal(insert('h', ref(1, 10, { name: 7 })), 'rejected: not a reference to an attachment')
  assert.equal(insert('i', ref(1, 10, { meta: 'x'.repeat(4096) })), 'rejected: not a reference to an attachment')
  // One the actor has, with another size, and one it does not have.
  assert.equal(insert('j', ref(1, 11)), 'rejected: no such attachment')
  assert.equal(insert('k', ref(2)), 'rejected: no such attachment')
})

test('a column that may be null holds no reference, and each column of a row is a reference of its own', async () => {
  const { db, push, stored, file } = make()
  await stored('ann', 1)
  await stored('ann', 2)
  assert.equal(push('ann', file('a', 1, { poster: null })), 'applied')
  assert.equal(push('ann', { table: 'files', key: ['a'], gen: 'g0', kind: 'update', values: { poster: { value: ref(2), base: 0 } } }), 'applied')
  const references = () => db.prepare('select col, attachment from mofu_references order by col').all().map((r) => ({ ...r }))
  assert.deepEqual(references(), [{ col: 'file', attachment: id(1) }, { col: 'poster', attachment: id(2) }])
  assert.equal(push('ann', { table: 'files', key: ['a'], gen: 'g0', kind: 'update', values: { poster: { value: null, base: 0 } } }), 'applied')
  assert.deepEqual(references(), [{ col: 'file', attachment: id(1) }])
})

test('a reference a device was shown is written into another row without sending anything, and one it was not shown is not', async () => {
  const { core, push, stored, file, attachments } = make({ check: ({ identity, before }) => (before ? {} : { include: [identity, 'bob'] }) })
  await stored('ann', 1)
  assert.equal(push('cat', file('c', 1)), 'rejected: no such attachment')
  assert.equal(push('bob', file('b', 1)), 'rejected: no such attachment')
  assert.equal(push('ann', file('a', 1)), 'applied')
  assert.equal(push('bob', file('b', 1)), 'applied')
  assert.equal(push('cat', file('c', 1)), 'rejected: no such attachment')
  assert.equal(typeof (await attachments.read('bob', id(1))), 'object')
  assert.equal(await attachments.read('cat', id(1)), 404)
  // The app's own write on the server may leave any the actor has, of that size.
  core.insert('files', { id: 's', message: 'm', file: ref(1) }, 'gs')
  assert.throws(() => core.insert('files', { id: 't', message: 'm', file: ref(1, 11) }, 'gt'), /no such attachment/)
  assert.throws(() => core.insert('files', { id: 'u', message: 'm', file: ref(9) }, 'gu'), /no such attachment/)
})

test('an attachment over what the app takes, of no size, or of more parts than storage takes is refused as too large; so is every one where the app takes none, and from one who may only read', async () => {
  const { attach } = make()
  assert.deepEqual(await attach('ann', 1, 3 * partBytes), { upload: 'n0' })
  assert.deepEqual(await attach('ann', 2, 3 * partBytes + 1), { refused: 'too large' })
  assert.deepEqual(await attach('ann', 3, 0), { refused: 'too large' })
  assert.deepEqual(await attach('ann', 4, 1.5), { refused: 'too large' })
  assert.deepEqual(await attach('bob', 1, 3 * partBytes), { refused: 'taken' })
  assert.deepEqual(await attach('ann', 1, 5), { refused: 'taken' })

  const none = make({ taken: false })
  assert.deepEqual(await none.attach('ann', 1), { refused: 'too large' })
  assert.equal(none.push('ann', none.file('a', 1)), 'rejected: no such attachment')

  const many = make({ attachments: { maxBytes: 2 ** 50, storage: new Memory() } })
  assert.deepEqual(await many.attach('ann', 1, 10_000 * partBytes + 1), { refused: 'too large' })

  const reader = make({ connect: (identity) => (identity === 'ann' ? 'write' : 'read') })
  assert.deepEqual(await reader.attach('bob', 1), { refused: 'too large' })
  assert.equal(reader.storage.uploads.size, 0)
  const { upload } = await reader.attach('ann', 2)
  assert.equal(await reader.attachments.part('bob', id(2), upload, 1, 10), 403)
  assert.equal(await reader.attachments.complete('bob', id(2), upload, ['10']), 403)
  assert.equal(await reader.attachments.read('bob', id(2)), 404)
  assert.equal(await reader.attachments.read('nobody', id(2)), 404)
})

test('one who may not connect is answered 403, whatever is asked', async () => {
  const { attach, attachments } = make({ connect: (identity) => (identity === 'ann' ? 'write' : null) })
  const { upload } = await attach('ann', 1)
  assert.equal(await attachments.part('eve', id(1), upload, 1, 10), 403)
  assert.equal(await attachments.complete('eve', id(1), upload, ['10']), 403)
  assert.equal(await attachments.read('eve', id(1)), 403)
})

test('a part is taken only under its number and as long as that part is: 8 MiB, and the last one whatever is left', async () => {
  const { attach, attachments } = make()
  const { upload } = await attach('ann', 1, 2 * partBytes + 5)
  const part = (n: number, length: number) => attachments.part('ann', id(1), upload, n, length)
  assert.deepEqual(await part(1, partBytes), { name: upload, upload: `upload ${upload}` })
  assert.deepEqual(await part(2, partBytes), { name: upload, upload: `upload ${upload}` })
  assert.deepEqual(await part(3, 5), { name: upload, upload: `upload ${upload}` })
  assert.equal(await part(3, partBytes), 400)
  assert.equal(await part(1, 5), 400)
  assert.equal(await part(0, partBytes), 400)
  assert.equal(await part(4, 5), 400)
  assert.equal(await part(1.5, partBytes), 400)
  assert.equal(await attachments.part('ann', 'not an id', upload, 1, 5), 404)
  // Completing takes a mark for each part, each of them text.
  assert.equal(await attachments.complete('ann', id(1), upload, ['a', 'b']), 400)
  assert.equal(await attachments.complete('ann', id(1), upload, ['a', 'b', 3]), 400)
  assert.equal(await attachments.complete('ann', id(1), upload, 'abc'), 400)
})

test('storage that does not answer has refused nothing: a socket that asked is closed, so that its device asks again, and completing is answered 503', async () => {
  const { storage, socket, attach, attachments, failed, db } = make()
  storage.next = down
  assert.deepEqual(await attach('ann', 1), {})
  assert.ok(socket('ann').closed)
  assert.equal(failed.length, 1)
  assert.equal(db.prepare('select count(*) as n from mofu_attachments').get()!.n, 0)

  const again = make()
  const { upload } = await again.attach('ann', 1)
  again.storage.next = down
  assert.equal(await again.attachments.complete('ann', id(1), upload, ['10']), 503)
  assert.deepEqual(await again.attach('ann', 1), { upload })
  // Storage completed it, and the answer was lost: asked again, the actor finds the object.
  again.storage.next = async () => {
    again.storage.uploads.delete(upload)
    again.storage.objects.set(upload, 10)
    throw new Error('the answer was lost')
  }
  assert.equal(await again.attachments.complete('ann', id(1), upload, ['10']), 503)
  assert.equal(await again.attachments.complete('ann', id(1), upload, ['10']), 204)
  assert.deepEqual(await again.attach('ann', 1), { stored: true })
  void attachments
})

test('an object that is not as long as was declared is not the attachment: its name is given up, and another upload begun', async () => {
  const { db, storage, attach, attachments } = make()
  const { upload } = await attach('ann', 1, 10)
  assert.equal(await attachments.complete('ann', id(1), upload, ['7']), 409)
  assert.deepEqual(await attach('ann', 1, 10), { upload: 'n1' })
  assert.deepEqual(db.prepare('select name from mofu_released').all().map((r) => r.name), [upload])
  assert.equal(await attachments.complete('ann', id(1), upload, ['10']), 409)
  assert.equal(await attachments.complete('ann', id(1), 'n1', ['10']), 204)
  assert.ok(storage.objects.has('n1'))
})

test('one thing at a time is done with an upload: what is asked of it meanwhile waits for the outcome', async () => {
  const { storage, attach, attachments, socket } = make()
  // Asked twice at once, one upload is begun.
  const [first, second] = await Promise.all([attach('ann', 1), (async () => {
    const s = socket('ann')
    await attachments.attach('ann', true, id(1), 10, 'image/png')
    return s
  })()])
  assert.deepEqual(first, { upload: 'n0' })
  assert.equal(storage.uploads.size, 1)
  void second
  // Completed twice at once, it is stored once, and the second is told it takes no more.
  let release!: () => void
  storage.next = () => new Promise<void>((done) => (release = done)) as Promise<never>
  const both = [attachments.complete('ann', id(1), 'n0', ['10']), attachments.complete('ann', id(1), 'n0', ['10']), attachments.read('ann', id(1))]
  await new Promise((done) => setTimeout(done, 5))
  release()
  assert.deepEqual(await Promise.all(both), [204, 409, { name: 'n0', type: 'image/png', size: 10 }])
})

test('a row deleted with the one it follows references nothing, and its attachment is released in its time', async () => {
  const { db, core, storage, push, stored, file, attachments, at } = make()
  await stored('ann', 1)
  assert.equal(push('ann', file('a', 1)), 'applied')
  at(10 * 60 * 60 * 1000)
  await attachments.sweep()
  assert.equal(db.prepare('select count(*) as n from mofu_attachments').get()!.n, 1)
  core.delete('messages', ['m'])
  assert.equal(db.prepare('select count(*) as n from mofu_references').get()!.n, 0)
  // An hour from when it lost its last reference, and thirty days from when it was released.
  at(10.5 * 60 * 60 * 1000)
  await attachments.sweep()
  assert.equal(db.prepare('select count(*) as n from mofu_attachments').get()!.n, 1)
  assert.equal(attachments.due, 11 * 60 * 60 * 1000 + 1)
  at(attachments.due!)
  await attachments.sweep()
  assert.equal(db.prepare('select count(*) as n from mofu_attachments').get()!.n, 0)
  assert.deepEqual(storage.deleted, [])
  assert.equal(attachments.due, 11 * 60 * 60 * 1000 + 1 + 30 * 24 * 60 * 60 * 1000 + 1)
  at(attachments.due!)
  await attachments.sweep()
  assert.deepEqual(storage.deleted, ['n0'])
  assert.equal(attachments.due, undefined)
})

test('a released object that storage did not delete keeps its name, and is deleted an hour later', async () => {
  const { db, core, storage, failed, push, stored, file, attachments, at } = make()
  await stored('ann', 1)
  assert.equal(push('ann', file('a', 1)), 'applied')
  core.delete('messages', ['m'])
  at(attachments.due!)
  await attachments.sweep()
  const names = () => db.prepare('select name from mofu_released').all().map((r) => r.name)
  assert.deepEqual(names(), ['n0'])
  const when = attachments.due!
  at(when)
  const remove = storage.delete.bind(storage)
  storage.delete = down
  await attachments.sweep()
  assert.equal(failed.length, 1)
  assert.deepEqual(names(), ['n0'])
  // Not at once, which would be again and again while storage is down.
  storage.delete = remove
  assert.equal(attachments.due, when + 3_600_000 + 1)
  await attachments.sweep()
  assert.deepEqual(storage.deleted, [])
  at(attachments.due!)
  await attachments.sweep()
  assert.deepEqual(storage.deleted, ['n0'])
  assert.deepEqual(names(), [])
  assert.equal(attachments.due, undefined)
})

test('a message on the socket that is no attach is passed over', async () => {
  const { attach, socket, core } = make()
  await core.attach(socket('ann'), { type: 'attach', id: 'nope', size: 10, mediaType: 'x' })
  await core.attach(socket('ann'), { type: 'attach', id: id(1), size: '10' as unknown as number, mediaType: 'x' })
  assert.deepEqual(socket('ann').got.filter((m) => m.type === 'attached'), [])
  assert.deepEqual(await attach('ann', 1), { upload: 'n0' })
})
