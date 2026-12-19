import { test } from 'node:test'
import assert from 'node:assert/strict'
import fc from 'fast-check'
import { Device, type Change, type Down, type Hello, type Socket } from '../src/model.ts'
import { World, type Step } from '../src/world.ts'
import { expectOf } from '../src/vectors.ts'
import { LoggingActor } from './log.ts'
import { rules, runs, history, steps } from './steps.ts'

// Catch-up sends what the rows have come to, not each change on the way. Two
// worlds are given the same steps: in one a device that connects is sent what
// its rows have come to, in the other it reads every change in turn,
// as if it had never been away. From outside the two must not be told apart,
// at any step: not only once caught up, but in what is pushed, judged and
// confirmed after. But for one thing: a document the app was shown beneath its
// own unsent writes is in them from then on, though the row it came with is
// deleted (the model's `shown`). A device that was away was not shown it.
// So its row may hold what the other world's does not, and a merge of that
// very thing would change one row and leave the other as it was. From there
// on each merge brings something neither row holds.

/** A catch-up message that brings, beside itself, the entries it stands for. */
type Replayed = Down & { entries?: Down[] }

class ReplayingActor extends LoggingActor {
  override hello(sock: Socket, h: Hello): undefined {
    const from = sock.down.length
    super.hello(sock, h)
    const last = sock.down.at(-1) as Replayed | undefined
    if (sock.down.length === from || last?.type !== 'line' || last.after === undefined) return
    last.entries = [...this.every.filter((e) => e.version > h.cursor!).map((e) => this.message(e, h.client, sock)), { ...last, changes: [], after: this.version }]
  }
}
class ReplayingDevice extends Device {
  override receive(m: Replayed, sock?: Socket) {
    if (!m.entries) return super.receive(m, sock)
    for (const e of m.entries) super.receive(e, sock)
  }
}

/** What each batch came to, operation by operation, and what each device still has to send. */
const judged = (w: World) => [[...w.actor.outcomes], w.devices.map((d) => [d.outbox.map((o) => [o.seq, o.kind]), d.sent, d.cursor, d.seen, [...d.ranges], versions(d)])]
const versions = (d: Device) => Object.values(d.confirmed).map((rows) => [...rows].sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, r]) => [k, r.a.ver, r.b.ver, r.arrival, r.gens.length]))

const seen = { missed: 0, deleted: 0, remade: 0, restarted: 0, pushed: 0 }
const note = (w: World, d: number) => {
  const m = w.socks[d]!.down[0] as Replayed | undefined
  if (!m?.entries || m.entries.length < 2) return
  const all = m.entries.flatMap((e) => (e.type === 'line' ? e.changes : []))
  const remade = (c: Change, i: number) => c.kind === 'insert' && all.slice(0, i).some((x) => x.kind === 'delete' && x.table === c.table && x.key === c.key)
  seen.missed++
  if (all.some((c) => c.kind === 'delete')) seen.deleted++
  if (all.some(remade)) seen.remade++
  if (all.some((c) => c.kind === 'update' && c.restarted)) seen.restarted++
  if (w.devices[d]!.outbox.length > 0) seen.pushed++
}

/** Documents, with nothing asked of them but that the one who was shown more has no less. */
const fewer = (less: unknown, more: unknown, in_ = ''): unknown => {
  if (['doc', 'payload'].includes(in_) && Array.isArray(less) && Array.isArray(more)) return less.every((x) => more.includes(x)) ? more : less
  if (Array.isArray(less) && Array.isArray(more)) return less.map((x, i) => fewer(x, more[i]))
  if (less && more && typeof less === 'object' && typeof more === 'object') return Object.fromEntries(Object.entries(less).map(([k, v]) => [k, fewer(v, (more as Record<string, unknown>)[k], k)]))
  return less
}

/** Two worlds under the same rules: `net` sends a device that connects what its rows have come to, `replayed` every entry. */
const worlds = (devices: number, start: World['actor']['rules']) => {
  const net = new World(devices)
  const replayed = new World(devices)
  replayed.actor = new ReplayingActor()
  replayed.devices = replayed.devices.map((d) => new ReplayingDevice(d.id, d.identity))
  net.actor.rules = replayed.actor.rules = start
  return { net, replayed }
}

const alike = (devices: number, tables: ('t' | 'm' | 'c')[]) => () => {
  fc.assert(
    fc.property(rules, history(steps(devices, tables)), (start, list) => {
      const { net, replayed } = worlds(devices, start)
      let shownMore = false
      let unheld = 100
      const same = (what?: string) => {
        const [less, more] = [net, replayed].map((w) => [expectOf(w), judged(w)])
        assert.deepEqual(shownMore ? fewer(less, more) : less, more, what)
      }
      const step = (s: Step) => {
        if (s.do === 'deviceReads') {
          note(replayed, s.d)
          const entries = (replayed.socks[s.d]!.down[0] as Replayed | undefined)?.entries ?? []
          const waits = (c: Change) => replayed.devices[s.d]!.outbox.some((o) => o.kind === 'merge' && o.table === c.table && o.key === c.key)
          shownMore ||= entries.some((e) => e.type === 'line' && e.changes.some((c) => c.kind === 'delete' && waits(c)))
        }
        const done = shownMore && (s.do === 'merge' || s.do === 'serverMerge') ? { ...s, payload: [unheld++] } : s
        net.step(done)
        replayed.step(done)
        same(s.do)
      }
      for (const s of list) step(s)
      // On from there: each connects, sends what it has, hears what came of it, and connects again.
      for (let round = 0; round < 2; round++) {
        for (let d = 0; d < devices; d++) {
          step({ do: 'disconnect', d })
          step({ do: 'connect', d })
          for (let i = 0; i < 6; i++) for (const s of ['actorReads', 'deviceReads', 'push'] as const) step({ do: s, d })
          step({ do: 'set', d, table: tables[0]!, key: 'k', col: 'b', value: d + round, bad: false })
          step({ do: 'merge', d, table: tables[0]!, key: 'k', payload: [d + 1], bad: false })
        }
      }
      net.settle()
      replayed.settle()
      same()
    }),
    { numRuns: Math.ceil(runs / 5) },
  )
}

// The one difference allowed, as it is, with nothing put in place of what is merged. A device with writes of
// its own to a row is away while the row's document is given 2, the row is deleted and it is made again.
test('a device that read every entry was shown a document the other was not, and a merge of it changes one row only', () => {
  const { net, replayed } = worlds(2, { a: 'overwrite', b: 'overwrite' })
  const both = (s: Step) => (net.step(s), replayed.step(s))
  const settled = () => (net.settle(), replayed.settle(), [net, replayed].map((w) => [expectOf(w), judged(w)]))
  const row = { a: 0, b: null, n: 0, partition: 'x', parentKey: 'k', exclude: [] }
  const merge = (payload: number[]): Step => ({ do: 'merge', d: 1, table: 't', key: 'k', payload, bad: false })
  const history: Step[] = [
    { do: 'connect', d: 1 },
    { do: 'actorReads', d: 1 },
    { do: 'deviceReads', d: 1 },
    { do: 'serverInsert', table: 't', key: 'k', ...row, doc: [2], include: [1] },
    { do: 'insert', d: 1, table: 't', key: 'k', bad: false, ...row, doc: [] },
    { do: 'serverDelete', table: 't', key: 'k' },
    { do: 'deviceReads', d: 1 },
    { do: 'serverInsert', table: 't', key: 'k', ...row, doc: [] },
    merge([5]),
    { do: 'disconnect', d: 1 },
    { do: 'connect', d: 1 },
  ]
  for (const s of history) both(s)
  /** The document of the row, as the actor holds it and as each device sees it. */
  const docs = (w: World) => [expectOf(w).actor, ...expectOf(w).devices.map((d) => d.sees)].map((at) => at.t?.[0]?.doc)
  // Once all is sent and heard, the worlds are one but for the 2 in every copy of the document.
  const [less, more] = settled()
  assert.deepEqual(docs(net), [[5], [5], [5]])
  assert.deepEqual(docs(replayed), [[2, 5], [2, 5], [2, 5]])
  assert.deepEqual(fewer(less, more), more)
  // A merge of 2 is a change where the row has no 2, and none where it has: the documents are one again,
  // and the world that changed is one version on.
  const before = net.actor.version
  both(merge([2]))
  settled()
  assert.deepEqual([net.actor.version, replayed.actor.version], [before + 1, before])
  const rest = (w: World) => ({ ...expectOf(w), actor: { ...expectOf(w).actor, version: 0 } })
  assert.deepEqual(rest(net), rest(replayed))
})

test('a device sent what its rows have come to behaves as one that read every entry: a table held whole', alike(2, ['t']))
test('a device sent what its rows have come to behaves as one that read every entry: every table, two identities', alike(3, ['t', 'm', 'c']))
test('a device sent what its rows have come to behaves as one that read every entry: partitions and pages', alike(2, ['m', 'c']))
// The comparison is worth something only where there was something to miss.
test('the histories compared have devices that missed several changes, deletes, rows made again and restarts', () => {
  for (const [what, n] of Object.entries(seen)) assert.ok(n >= 20, `${what}: ${n}`)
  if (process.env.SEEN) console.log(seen)
})
