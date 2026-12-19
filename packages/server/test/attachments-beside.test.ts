import { test } from 'node:test'
import assert from 'node:assert/strict'
import fc from 'fast-check'
import { DatabaseSync } from 'node:sqlite'
import { IDLE, PARTS, RESTORE, Storage as Stored, World, type Step } from '../../model/src/attachments.ts'
import { Core, partBytes, type Changes, type Connection, type Operation, type Storage } from '../src/index.ts'
import { nodeSql } from './node.ts'

// The core's attachments beside their model (packages/model/src/attachments.ts). Each step is done twice: by the model's actor, in
// memory, and by the core, on SQLite with storage that does what the model's does. After each step the two must hold the same,
// have answered the same, and have told the same sockets that an attachment is stored.
//
// Two things the model does are not the core's to do, and are left out: a restore (version 1 has none), and a row written over by
// someone it is not for, or for others than before (a row's visibility is settled where it is made).

const runs = Number(process.env.RUNS ?? 300)
const manifest = {
  actor: 'model',
  tables: [{ name: 'files', key: ['id'], paged: false, columns: [{ name: 'id', type: 'text' as const, nullable: false, representation: 'value' as const }, { name: 'file', type: 'text' as const, nullable: false, representation: 'value' as const, attachment: true }] }],
}
const hex = (attachment: number) => attachment.toString(16).padStart(32, '0')
const reference = (attachment: number, parts: number) => JSON.stringify({ id: hex(attachment), size: parts * partBytes, type: 'x' })

/** Storage as the model has it, asked as the core asks. */
class Fake implements Storage {
  inner = new Stored()
  /** The actor stops as soon as storage has completed an upload: the answer does not reach it. */
  stops = false
  async begin(name: string) {
    this.inner.begin(name)
    return `upload of ${name}`
  }
  async complete(name: string, _upload: string, marks: string[]) {
    if (!this.inner.complete(name, marks.map(Number))) return undefined
    if (this.stops) throw new Error('the actor stopped')
    return marks.length * partBytes
  }
  async abort(name: string) {
    this.inner.abort(name)
  }
  async size(name: string) {
    const parts = this.inner.objects.get(name)
    return parts && parts.length * partBytes
  }
  async delete(names: string[]) {
    this.inner.deletes.push(...names)
  }
}

class Beside {
  model = new World()
  storage = new Fake()
  db = new DatabaseSync(':memory:')
  core: Core
  now = 0
  names = 0
  /** Whom the row being made is for. */
  include: string[] = []
  sockets = new Map<number, Connection & { got: any[] }>()
  batches = [0, 0, 0]
  gens = new Map<string, string>()
  made = 0

  constructor() {
    this.db.exec('create table files (id text primary key not null, file text not null)')
    this.core = new Core({
      sql: nodeSql(this.db),
      manifest,
      newActorId: () => 'actor',
      now: () => this.now,
      check: ({ before }) => (before ? {} : { include: this.include }),
      attachments: { maxBytes: 100 * partBytes, storage: this.storage, unreferenced: IDLE, kept: RESTORE, newName: () => `n${this.names++}` },
      failed: () => {},
    })
    this.core.start()
    for (const device of [0, 1, 2]) this.connect(device)
  }

  private connect(device: number) {
    const got: any[] = []
    const socket = { client: `c${device}`, identity: String(device), place: null, got, send: (m: object) => void got.push(JSON.parse(JSON.stringify(m))), close: () => {} }
    this.sockets.set(device, socket)
    this.core.hello(socket, { type: 'hello', contract: '', client: socket.client, account: socket.identity, actor: null, cursor: null, syncedIdentity: null })
  }
  private push(device: number, op: Record<string, unknown>) {
    const socket = this.sockets.get(device)!
    socket.got.length = 0
    this.core.push(socket, { type: 'push', batch: ++this.batches[device]!, ops: [{ ...op, seq: 1 } as unknown as Operation] })
    return (socket.got.find((m) => m.type === 'changes' && m.results) as Changes).results![0]![1]
  }

  /** One step, by both. Nothing where the core has no such step. */
  async step(s: Step) {
    const { model: w, core } = this
    const attachments = core.attachments!
    let answer: number | string | undefined
    let read: { name: string | null; pending: boolean } | undefined
    for (const socket of this.sockets.values()) socket.got.length = 0

    if (s.do === 'write') {
      const there = w.actor.rows.get(s.key)
      if (there && !there.visibleTo.includes(s.device)) return
      if (there) s = { ...s, visibleTo: there.visibleTo }
    }
    switch (s.do) {
      case 'pass':
        this.now += s.time
        break
      case 'ask': {
        const socket = this.sockets.get(s.device)
        if (!socket) break
        await core.attach(socket, { type: 'attach', id: hex(s.attachment), size: (s.size ?? PARTS) * partBytes, mediaType: 'x' })
        const said = socket.got.find((m) => m.type === 'attached')
        answer = said.upload ?? (said.stored ? 'stored' : said.refused)
        break
      }
      case 'send': {
        const upload = w.kept.get(s.attachment)?.upload
        if (upload === undefined) break
        const may = await attachments.part(String(s.device), hex(s.attachment), upload, s.part + 1, partBytes)
        if (typeof may === 'number') answer = may
        else assert.deepEqual(may, { name: upload, upload: `upload of ${upload}` })
        break
      }
      case 'put': {
        const sent = w.sending[s.which]
        if (sent) this.storage.inner.put(sent.upload, sent.part, sent.content)
        break
      }
      case 'report': {
        const report = w.reports[s.which]
        if (report && !s.lost && report.answer === 'gone') await attachments.gone(hex(report.attachment), report.upload)
        break
      }
      case 'complete': {
        const kept = w.kept.get(s.attachment)
        if (!kept) break
        const marks = Array.from(kept.marks).filter((mark) => mark !== undefined)
        if (marks.length < kept.size && !s.early) break
        this.storage.stops = s.stops ?? false
        const status = await attachments.complete(String(s.device), hex(s.attachment), kept.upload, marks.map(String))
        this.storage.stops = false
        // Stopped, it answered nothing.
        if (status !== 503) answer = status
        break
      }
      case 'end': {
        const held = w.actor.attachments.get(s.attachment)
        if (held) this.storage.inner.abort(held.name)
        break
      }
      case 'write': {
        if (!this.sockets.has(s.device)) break
        const file = reference(s.attachment, s.size ?? w.actor.attachments.get(s.attachment)?.size ?? PARTS)
        if (w.actor.rows.has(s.key)) answer = this.push(s.device, { table: 'files', key: [s.key], gen: this.gens.get(s.key)!, kind: 'update', values: { file: { value: file, base: 0 } } })
        else {
          const gen = `g${this.made++}`
          this.include = [...new Set([s.device, ...s.visibleTo])].map(String)
          answer = this.push(s.device, { table: 'files', key: [s.key], gen, kind: 'insert', values: { id: s.key, file }, seen: Number.MAX_SAFE_INTEGER })
          if (answer === 'applied') this.gens.set(s.key, gen)
        }
        break
      }
      case 'delete':
        if (w.actor.rows.has(s.key)) core.delete('files', [s.key])
        break
      case 'read': {
        if (!this.sockets.has(s.device)) break
        const got = await attachments.read(String(s.device), hex(s.attachment))
        read = { name: typeof got === 'object' ? got.name : null, pending: got === 409 }
        assert.ok(typeof got === 'object' || got === 404 || got === 409)
        break
      }
      case 'answer':
        break
      case 'connect':
        if (!this.sockets.has(s.device)) this.connect(s.device)
        break
      case 'disconnect': {
        const socket = this.sockets.get(s.device)
        if (socket) core.closed(socket)
        this.sockets.delete(s.device)
        break
      }
      case 'alarm':
        await attachments.sweep()
        break
      case 'land': {
        // The same delete as the model's: the two ask for them in the order each reads its attachments, which is not the same.
        const at = this.storage.inner.deletes.indexOf(w.storage.deletes[s.which]!)
        if (at >= 0) this.storage.inner.land(at, s.lost)
        break
      }
      case 'restore':
        return
    }

    w.step(s)
    assert.deepEqual(w.check(), [])
    const here = JSON.stringify(s)
    const said = w.said.filter((x) => x.step === w.steps.length - 1)
    // What the actor itself answered. A part's answer from storage, and what a device does with an answer to a read, are not its.
    // An `ask` is answered at once, and may be answered that the attachment is stored.
    if (s.do === 'ask') assert.deepEqual(answer, said.shift()?.said, here)
    else if (['send', 'complete', 'write'].includes(s.do)) assert.deepEqual(answer, said.find((x) => x.said !== 'stored')?.said, here)
    if (s.do === 'read') assert.deepEqual(read, w.lastRead && { name: w.lastRead.name, pending: w.lastRead.pending }, here)
    const told = [...this.sockets].flatMap(([device, socket]) => socket.got.filter((m) => m.type === 'stored').map((m) => `${device} ${m.id}`)).sort()
    assert.deepEqual(told, said.filter((x) => x.said === 'stored').map((x) => `${x.to} ${hex(x.attachment)}`).sort(), here)

    const all = (query: string) => this.db.prepare(query).all() as Record<string, any>[]
    assert.deepEqual(
      all('select * from mofu_attachments order by id').map((a) => ({ id: a.id, state: a.state, size: a.size / partBytes, grantedTo: Number(a.identity), name: a.name, at: a.at })),
      [...w.actor.attachments].sort(([x], [y]) => x - y).map(([id, a]) => ({ id: hex(id), state: a.state, size: a.size, grantedTo: a.grantedTo, name: a.name, at: a.at })),
      here,
    )
    const rows = [...w.actor.rows].sort(([x], [y]) => (x < y ? -1 : 1)).map(([key, row]) => ({ key, file: reference(row.reference.id, row.reference.size) }))
    assert.deepEqual(all('select id as key, file from files order by id').map((r) => ({ ...r })), rows, here)
    assert.deepEqual(all('select key, attachment from mofu_references order by key').map((r) => ({ ...r })), rows.map((r) => ({ key: JSON.stringify([r.key]), attachment: JSON.parse(r.file).id })), here)
    const byName = <T extends { name: string }>(list: T[]) => list.sort((x, y) => (x.name < y.name ? -1 : 1))
    assert.deepEqual(byName(all('select name, at from mofu_released').map((r) => ({ name: r.name, at: r.at }))), byName(w.actor.released.map((r) => ({ ...r }))), here)
    assert.deepEqual({ ...this.storage.inner, deletes: [...this.storage.inner.deletes].sort() }, { ...w.storage, deletes: [...w.storage.deletes].sort() }, here)
  }
}

const device = fc.constantFrom(0, 1, 2)
const attachment = fc.integer({ min: 0, max: 3 })
const key = fc.constantFrom('k', 'j', 'i')
const time = fc.oneof({ weight: 5, arbitrary: fc.integer({ min: 1, max: 2 }) }, { weight: 1, arbitrary: fc.integer({ min: RESTORE, max: RESTORE + 2 }) })
const rarely = <T,>(arb: fc.Arbitrary<T>) => fc.oneof({ weight: 9, arbitrary: fc.constant(undefined) }, { weight: 1, arbitrary: arb })
const part = fc.nat(PARTS - 1)
const which = fc.nat(2)
const whole = (attachment: number, part: number): Step[] => [{ do: 'send', device: World.owner(attachment), attachment, part }, { do: 'put', which: 0 }, { do: 'report', which: 0 }]
const upload = (a: number): Step[] => [{ do: 'ask', device: World.owner(a), attachment: a }, ...Array.from({ length: PARTS }, (_, p) => whole(a, p)).flat(), { do: 'complete', device: World.owner(a), attachment: a }]

// The steps of the model's own random histories, but for a restore.
const step: fc.Arbitrary<Step[]> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ do: fc.constant('pass' as const), time }).map((s) => [s]) },
  { weight: 5, arbitrary: fc.tuple(attachment, rarely(device), rarely(fc.constant(PARTS + 1))).map(([a, d, size]) => [{ do: 'ask' as const, device: d ?? World.owner(a), attachment: a, size }]) },
  { weight: 6, arbitrary: fc.tuple(attachment, part).map(([a, p]) => whole(a, p)) },
  { weight: 4, arbitrary: attachment.map(upload) },
  { weight: 5, arbitrary: fc.tuple(attachment, rarely(device), rarely(fc.constant(true)), rarely(fc.constant(true))).map(([a, d, early, stops]) => [{ do: 'complete' as const, device: d ?? World.owner(a), attachment: a, early, stops }]) },
  { weight: 3, arbitrary: fc.tuple(attachment, part, rarely(device), rarely(fc.constant(7))).map(([a, p, d, content]) => [{ do: 'send' as const, device: d ?? World.owner(a), attachment: a, part: p, content }]) },
  { weight: 3, arbitrary: which.map((which) => [{ do: 'put' as const, which }]) },
  { weight: 4, arbitrary: fc.record({ do: fc.constant('report' as const), which, lost: rarely(fc.constant(true)) }).map((s) => [s]) },
  { weight: 1, arbitrary: attachment.map((attachment) => [{ do: 'end' as const, attachment }]) },
  { weight: 6, arbitrary: fc.record({ do: fc.constant('write' as const), device, key, attachment, visibleTo: fc.subarray([0, 1, 2]), size: rarely(fc.constant(PARTS + 2)) }).map((s) => [s]) },
  { weight: 3, arbitrary: key.map((key) => [{ do: 'delete' as const, key }]) },
  { weight: 6, arbitrary: fc.record({ do: fc.constant('read' as const), device, attachment, slow: fc.boolean() }).map((s) => [s]) },
  { weight: 2, arbitrary: which.map((which) => [{ do: 'answer' as const, which }]) },
  { weight: 3, arbitrary: device.map((device) => [{ do: 'connect' as const, device }]) },
  { weight: 2, arbitrary: device.map((device) => [{ do: 'disconnect' as const, device }]) },
  { weight: 5, arbitrary: fc.constant<Step[]>([{ do: 'alarm' }]) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant('land' as const), which, lost: fc.boolean() }).map((s) => [s]) },
)
const history = fc.array(step, { maxLength: 150, size: 'max' }).map((steps) => steps.flat())

const run = async (steps: Step[]) => {
  const both = new Beside()
  for (const s of steps) await both.step(s)
  return both
}

test('an attachment granted, sent, completed, referenced, read, released and deleted, by the model and by the core', async () => {
  const both = await run([
    ...upload(0),
    { do: 'write', device: 0, key: 'k', attachment: 0, visibleTo: [1] },
    { do: 'read', device: 1, attachment: 0 },
    { do: 'read', device: 2, attachment: 0 },
    { do: 'delete', key: 'k' },
    { do: 'pass', time: IDLE + 1 },
    { do: 'alarm' },
    { do: 'pass', time: RESTORE + 1 },
    { do: 'alarm' },
    { do: 'land', which: 0, lost: false },
  ])
  assert.equal(both.storage.inner.objects.size, 0)
  assert.equal(both.model.actor.attachments.size, 0)
})

test('random histories of attachments leave the core as they leave the model, at every step', async () => {
  await fc.assert(fc.asyncProperty(history, async (steps) => void (await run(steps))), { numRuns: runs })
})
