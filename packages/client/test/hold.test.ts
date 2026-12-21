import { afterEach, test } from 'node:test'
import { getEventListeners } from 'node:events'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import fc from 'fast-check'
import { Core, type Connection as Line, type FromActor } from '@mofu-sync/server'
import { encoder, fromDevice } from '@mofu-sync/definition/wire'
import { nodeSql } from '../../server/test/node.ts'
import { serverTable } from '../../orm/src/table.ts'
import { table, text } from '@mofu-sync/definition/schema'
import { lines } from './tables.ts'
import type { Tabs } from '../src/index.ts'
import { mofu, UnavailableError, type Mofu } from '../src/mofu.ts'
import { definitionOf, nodeDatabase } from './node.ts'

// Holds: several tabs of one database, each opened, closed or killed at any time, with a network or without, over days.
// The server's core and the client are the real ones; sockets, locks and the clock are here.

const DAY = 86_400_000
const value = (name: string, type: 'text' | 'integer') => ({ name, type, nullable: false, representation: 'value' as const })
const manifest = {
  actor: 'workspace',
  tables: [
    {
      name: 'lines',
      key: ['id'],
      columns: [value('id', 'text'), value('room', 'text'), value('body', 'text')],
      partitionBy: 'room',
      paged: true,
    },
    { name: 'tasks', key: ['id'], columns: [value('id', 'text'), value('body', 'text')], paged: false },
  ],
}
const tasks = serverTable<{ id: string; body: string; workspace: string | null }, 'workspace', 'tasks'>({
  name: 'tasks',
  ...table({ id: text(), body: text() }, { key: 'id', sync: 'workspace' }),
})
const definition = definitionOf(manifest.tables)
const wire = encoder(definition.manifest)
/** A generation of the server's own, as bytes in hex: a socket carries it as bytes. */
const gen = (n: number) => n.toString(16).padStart(16, '0')
const create = (more = '') =>
  `create table lines (id text primary key not null, room text not null, body text not null${more}); create table tasks (id text primary key not null, body text not null${more})`
const turn = () => new Promise<void>((r) => setImmediate(r))
const rest = async (n = 12) => {
  for (let i = 0; i < n; i++) await turn()
}
const until = async (what: string, test: () => boolean | Promise<boolean>) => {
  for (const end = Date.now() + 4000; !(await test()); await turn())
    if (Date.now() > end) assert.fail(`waited for in vain: ${what}`)
}

const worlds: World[] = []
afterEach(() => {
  for (const w of worlds.splice(0)) for (const t of [...w.tabs]) t.close()
  assert.equal(getEventListeners(window, 'pagehide').length, 0)
  assert.equal(getEventListeners(window, 'online').length, 0)
})
class World {
  db = new DatabaseSync(':memory:')
  cores = new Map<string, { core: Core; db: DatabaseSync }>()
  now = 1_000_000_000_000
  online = true
  may = true
  /** What every hello is answered, where it is not the core that answers. */
  says?: FromActor
  sockets = new Set<Socket>()
  opened = 0
  made = 0
  tabs: Tab[] = []
  locks: { tab: Tab; name: string }[] = []
  beforeGrant?: Promise<void>
  queue: Tab[] = []
  constructor() {
    worlds.push(this)
    this.db.exec(create(', workspace text'))
    for (const name of ['one', 'two']) {
      const db = new DatabaseSync(':memory:')
      db.exec(create())
      const core = new Core({
        sql: nodeSql(db),
        manifest,
        now: () => this.now,
        newActorId: () => name,
        pageSize: { lines: 2 },
        connect: () => (this.may ? 'write' : null),
      })
      core.start()
      this.cores.set(name, { core, db })
    }
  }
  async open() {
    const tab = new Tab(this)
    this.tabs.push(tab)
    tab.sync = (await mofu(
      {
        realtime: true,
        identity: 'me',
        server: 'wss://x',
        schema: { lines, tasks },
        definitions: [definition],
        database: tab.database,
      },
      {
        socket: (url) => new Socket(this, tab, url.split('/').at(-1)!) as unknown as WebSocket,
        timing: { linger: 3, look: 20, now: () => this.now },
      },
    )) as unknown as Mofu
    tab.sync.onFailedChange(() => {})
    return tab
  }
  lead() {
    const [first] = this.queue
    if (!first || first.leads) return
    first.leads = true
    void first.run!().then(() => first.leaves())
  }
  commit() {
    for (const t of this.tabs) for (const l of t.heard) setImmediate(() => t.alive && l())
  }
  server(name: string) {
    return this.cores.get(name)!
  }
  local(name: string, room: string) {
    return this.db
      .prepare(`select id, body from lines where workspace = ? and room = ? order by id`)
      .all(name, room)
      .map((r) => ({ ...r }))
  }
  kept(name: string, room: string) {
    const r = this.db
      .prepare(`select ranges from mofu_partitions where actor = ? and "partition" = ?`)
      .get(`workspace/${name}`, JSON.stringify(room))
    return (r ? JSON.parse(r.ranges as string) : []) as [number, number | null][]
  }
  /** What the server has of a room, in what this device says it holds of it. */
  should(name: string, room: string) {
    const ranges = this.kept(name, room)
    return this.server(name)
      .db.prepare(`select id, body, _mofu_arrival as at from lines where room = ? order by id`)
      .all(room)
      .filter((r) => ranges.some(([a, t]) => (r.at as number) > a && (t === null || (r.at as number) <= t)))
      .map(({ id, body }) => ({ id, body }))
  }
  say(tab: Tab, what: object) {
    const sent = JSON.stringify(what)
    for (const t of this.tabs) if (t.alive && tab.alive) for (const l of t.ears) setImmediate(() => t.alive && l(JSON.parse(sent)))
  }
}
class Tab {
  world: World
  sync!: Mofu
  alive = true
  leads = false
  run?: () => Promise<void>
  heard = new Set<() => void>()
  ears = new Set<(m: any) => void>()
  holds: { of: string; room?: string; release: () => void }[] = []
  constructor(world: World) {
    this.world = world
  }
  get database() {
    const inner = nodeDatabase(() => this.world.db)
    const { world } = this
    const tabs: Tabs = {
      // A lock is asked for, and granted a moment later.
      hold: (name) => {
        const lock = { tab: this, name }
        let over = false
        const grant = () => !over && this.alive && world.locks.push(lock)
        if (world.beforeGrant) void world.beforeGrant.then(grant)
        else setImmediate(grant)
        return () => {
          over = true
          world.locks = world.locks.filter((l) => l !== lock)
        }
      },
      held: async () => (await turn(), new Set(world.locks.map((l) => l.name))),
      say: (m) => world.say(this, m),
      listen: (l) => (this.ears.add(l), () => void this.ears.delete(l)),
    }
    return {
      tabs,
      // One that was killed does nothing more; what it had begun is over or undone.
      transaction: (body: any) =>
        (this.alive
          ? inner.transaction(body).then((x: any) => (world.commit(), this.alive ? x : new Promise(() => {})))
          : new Promise(() => {})) as any,
      committed: (l: () => void) => (this.heard.add(l), () => void this.heard.delete(l)),
      alone: (run: () => Promise<void>) => {
        this.run = run
        world.queue.push(this)
        setImmediate(() => world.lead())
        return new Promise<void>(() => {})
      },
    }
  }
  leaves() {
    this.world.queue = this.world.queue.filter((t) => t !== this)
    this.leads = false
    this.world.lead()
  }
  close() {
    this.sync.close()
    this.gone()
  }
  kill() {
    this.alive = false
    for (const s of this.world.sockets) if (s.tab === this) s.cut()
    this.gone()
    // The dead tab cannot send a final notification. Release the test
    // process's timers and window listeners only after isolating it.
    this.sync.close()
  }
  private gone() {
    this.alive = false
    this.world.locks = this.world.locks.filter((l) => l.tab !== this)
    this.world.tabs = this.world.tabs.filter((t) => t !== this)
    this.leaves()
  }
}
class Socket extends EventTarget {
  readyState = 0
  OPEN = 1
  tab: Tab
  name: string
  private world: World
  private line: Line
  constructor(world: World, tab: Tab, name: string) {
    super()
    this.world = world
    this.tab = tab
    this.name = name
    world.sockets.add(this)
    world.opened++
    assert.ok(
      [...world.sockets].filter((s) => s.name === name && s.readyState < 2).length <= 1,
      'one connection to an actor at a time',
    )
    this.line = {
      client: '',
      identity: 'me',
      place: null,
      send: (m) =>
        void setImmediate(
          () =>
            !this.left &&
            (this.readyState === 1 || this.world.online) &&
            this.tab.alive &&
            this.dispatchEvent(new MessageEvent('message', { data: wire.fromActor(m).buffer })),
        ),
      close: () => this.cut(),
    }
    setImmediate(() => {
      if (this.readyState !== 0) return
      if (!world.online) return this.cut()
      this.readyState = 1
      this.dispatchEvent(new Event('open'))
    })
  }
  send(data: Uint8Array) {
    const m = fromDevice(data)
    setImmediate(() => {
      if (this.readyState !== 1) return
      const { core } = this.world.server(this.name)
      const { says } = this.world
      if (m.type === 'hello' && says)
        return (this.dispatchEvent(new MessageEvent('message', { data: wire.fromActor(says).buffer })), this.cut())
      if (m.type === 'hello') (Object.assign(this.line, { client: m.client }), core.hello(this.line, m))
      else if (m.type === 'push') core.push(this.line, m)
      else if (m.type === 'ask') core.ask(this.line, m)
      else if (m.type === 'say') core.say(this.line, m)
      else core.next(this.line)
    })
  }
  /** Closed at this end: nothing more is heard. What was sent before the other end closed still is. */
  private left = false
  close() {
    this.left = true
    this.cut()
  }
  cut() {
    if (this.readyState > 1) return
    this.readyState = 3
    this.world.sockets.delete(this)
    this.world.server(this.name).core.closed(this.line)
    setImmediate(() => this.tab.alive && this.dispatchEvent(new Event('close')))
  }
}

// Node has no window to hear of a network.
const window = new EventTarget()
Object.assign(globalThis, {
  addEventListener: window.addEventListener.bind(window),
  removeEventListener: window.removeEventListener.bind(window),
  dispatchEvent: window.dispatchEvent.bind(window),
})

const of = fc.constantFrom('one', 'one', 'two')
const room = fc.constantFrom('a', 'b')
const t = fc.nat(2)
const one = <T extends string>(name: T, weight: number, rest: object = {}) => ({
  weight,
  arbitrary: fc.record({ do: fc.constant(name), ...rest }),
})
const step = fc.oneof(
  one('open', 2),
  one('close', 1, { t }),
  one('kill', 1, { t }),
  one('hold', 6, { t, of, room }),
  one('hold actor', 1, { t, of }),
  one('release', 5, { t, n: fc.nat(5) }),
  one('load', 6, { t, of, room, what: fc.constantFrom('newest', 'older', 'around', 'rows'), at: fc.nat(8), abort: fc.boolean() }),
  one('abort', 2),
  one('network', 2),
  one('access', 1),
  one('retry', 1, { t, of }),
  one('remove', 1, { t, of, discard: fc.boolean() }),
  one('server', 5, { of, room, what: fc.constantFrom('insert', 'insert', 'insert', 'edit', 'delete') }),
  one('write', 2, { of, room }),
  one('days', 2, { n: fc.constantFrom(1, 3, 8) }),
  one('wait', 4, { n: fc.nat(30) }),
  one('a while', 1),
) as fc.Arbitrary<any>
const runs = Number(process.env.RUNS ?? 300)

test('whatever tabs hold, let go of, load and are killed at, what is held comes, what is not stays a while, and nobody is connected for nothing', async () => {
  const seen = {
    loads: 0,
    aborted: 0,
    swept: 0,
    kills: 0,
    takeovers: 0,
    unavailableLoads: 0,
    offlineReady: 0,
    unavailable: 0,
    removed: 0,
  }
  await fc.assert(
    fc.asyncProperty(fc.array(step, { minLength: 5, maxLength: 60, size: 'max' }), async (steps) => {
      const w = new World()
      for (const [name, { core }] of w.cores)
        for (let i = 0; i < 5; i++)
          for (const r of ['a', 'b']) core.insert('lines', { id: `${name}-${r}${i}`, room: r, body: 'x' }, gen(w.made++))
      await w.open()
      const loads: { tab: Tab; done?: true; failed?: unknown; aborts?: AbortController; what: object }[] = []
      /** When somebody last held a room, by what the test did. */
      const last = new Map<string, number>()
      const holding = (key: string) =>
        w.tabs.some((x) => x.holds.some((h) => `${h.of}/${h.room}` === key)) ||
        loads.some((l) => !l.done && l.tab.alive && (l.what as any).what !== 'rows' && (l.what as any).key === key)
      const had = new Map<string, boolean>()
      let excused = false
      /** `cut`: the network went this moment, and what was begun before it may still end. */
      const look = (cut = false) => {
        for (const name of ['one', 'two'])
          for (const r of ['a', 'b']) {
            const key = `${name}/${r}`
            if (holding(key)) last.set(key, w.now)
            const here = w.kept(name, r).length > 0
            if (had.get(key) && !here && !excused) {
              seen.swept++
              assert.ok(!holding(key), `${key} was held and left`)
              assert.ok(w.now - (last.get(key) ?? 0) > 7 * DAY, `${key} left too soon`)
              assert.ok(w.online || cut, 'it left with no way back')
            }
            had.set(key, here)
          }
        excused = false
      }
      for (const s of steps) {
        const tab = w.tabs[s.t % Math.max(1, w.tabs.length)]
        if (s.do === 'open') {
          if (w.tabs.length < 3) await w.open()
        } else if (s.do === 'network') {
          w.online = !w.online
          if (!w.online) for (const x of [...w.sockets]) x.cut()
        } else if (s.do === 'access') {
          w.may = !w.may
          for (const { core } of w.cores.values()) core.recheck('me')
        } else if (s.do === 'days') {
          look()
          w.now += s.n * DAY
          look()
        } else if (s.do === 'wait') await rest(s.n)
        else if (s.do === 'a while') await new Promise((r) => setTimeout(r, 25))
        else if (s.do === 'abort') loads.findLast((l) => l.aborts && !l.done)?.aborts!.abort(new Error('left'))
        else if (s.do === 'server') {
          const { core, db } = w.server(s.of)
          const at = db.prepare('select id from lines where room = ? order by _mofu_arrival desc limit 1').get(s.room)
          if (s.what === 'insert') core.insert('lines', { id: `s${w.made}`, room: s.room, body: 'x' }, gen(w.made++))
          else if (at && s.what === 'edit') core.update('lines', [at.id as string], { body: `e${w.made++}` })
          else if (at) core.delete('lines', [at.id as string])
        } else if (s.do === 'write') {
          w.db.prepare(`insert into lines values (?, ?, 'mine', ?)`).run(`m${w.made++}`, s.room, s.of)
          w.commit()
        } else if (!tab) continue
        else if (s.do === 'close') tab.close()
        else if (s.do === 'kill') {
          if (tab.leads && w.tabs.length > 1) seen.takeovers++
          tab.kill()
          seen.kills++
        } else if (s.do === 'hold') {
          // As a screen does: it holds, and is told.
          const p = tab.sync.actor(definition, s.of).partition(lines, s.room)
          const [release, stop] = [p.hold(), p.status.subscribe(() => {})]
          tab.holds.push({ of: s.of, room: s.room, release: () => (release(), stop()) })
        } else if (s.do === 'hold actor') tab.holds.push({ of: s.of, release: tab.sync.actor(definition, s.of).hold() })
        else if (s.do === 'release') tab.holds.splice(s.n % Math.max(1, tab.holds.length), 1)[0]?.release()
        else if (s.do === 'retry') tab.sync.actor(definition, s.of).retry()
        else if (s.do === 'remove') {
          excused = true
          await tab.sync
            .actor(definition, s.of)
            .removeFromDevice({ discardChanges: s.discard })
            .then(
              () => seen.removed++,
              () => {},
            )
          look()
        } else if (s.do === 'load') {
          const aborts = s.abort ? new AbortController() : undefined
          const channel = tab.sync.actor(definition, s.of).partition(lines, s.room)
          const l: (typeof loads)[number] = { tab, aborts, what: { ...s, key: `${s.of}/${s.room}` } }
          loads.push(l)
          const going =
            s.what === 'newest'
              ? channel.loadNewest({ signal: aborts?.signal })
              : s.what === 'older'
                ? channel.loadOlder({ signal: aborts?.signal })
                : s.what === 'around'
                  ? channel.loadAround(s.at, { signal: aborts?.signal })
                  : tab.sync.actor(definition, s.of).loadRows(lines, [{ id: `${s.of}-${s.room}1` }, { id: 'none' }])
          void going
            .then(() => {
              l.done = true
              seen.loads++
              if (s.what !== 'rows' && !excused)
                assert.ok(
                  w.kept(s.of, s.room).some(([, t]) => t === null),
                  'it said it was here',
                )
            })
            .catch((e) => {
              l.done = true
              l.failed = e
              if (e.message === 'left') seen.aborted++
              if (e instanceof UnavailableError) seen.unavailableLoads++
            })
        }
        await rest(2)
        look(s.do === 'network')
        for (const x of w.tabs)
          for (const h of x.holds)
            if (h.room && !w.online) {
              // Whatever was here before is here with no network.
              const status = x.sync.actor(definition, h.of).partition(lines, h.room).status
              if (status.current === 'ready') seen.offlineReady++
              if (status.current === 'unavailable') seen.unavailable++
            }
      }
      // Where the server says no, nothing waits without end, in whichever tab.
      if (w.online && !w.may && w.tabs.length > 0) {
        globalThis.dispatchEvent(new Event('online'))
        for (const l of loads) if (l.tab.alive) await until(`a load ends: ${JSON.stringify(l.what)}`, () => !!l.done)
      }
      // Everything is well again.
      w.online = w.may = true
      if (w.tabs.length === 0) await w.open()
      for (const x of w.tabs) for (const n of ['one', 'two']) x.sync.actor(definition, n).retry()
      globalThis.dispatchEvent?.(new Event('online'))
      for (const l of loads) {
        await until(`a load: ${JSON.stringify(l.what)}`, () => {
          if (l.tab.alive && !l.done)
            for (const x of w.tabs) x.sync.actor(definition, (l.what as any).of).retry()
          return !!l.done
        })
        const closed = !l.tab.alive && l.failed instanceof DOMException && l.failed.name === 'AbortError'
        assert.ok(closed || !l.failed || (l.failed as Error).message === 'left' || l.failed instanceof UnavailableError, String(l.failed))
      }
      for (const x of w.tabs)
        for (const h of x.holds)
          if (h.room) {
            const { status, ranges } = x.sync.actor(definition, h.of).partition(lines, h.room)
            const stops = [status, ranges].map((l) => l.subscribe(() => {}))
            await until(
              `${h.of}/${h.room} is ready in each tab that holds it`,
              () => status.current === 'ready' && ranges.current.at(-1)?.through === null,
            )
            for (const stop of stops) stop()
          }
      const held = new Set(w.tabs.flatMap((x) => x.holds.map((h) => h.of)))
      for (const n of held)
        for (const x of w.tabs)
          await until('each tab says it is synced', () => x.sync.actor(definition, n).connection.current === 'synced')
      for (const n of held)
        for (const r of ['a', 'b'])
          await until(`${n}/${r} is what the server has`, () => JSON.stringify(w.local(n, r)) === JSON.stringify(w.should(n, r)))
      await until('what was written is sent', () => w.db.prepare('select count(*) as n from mofu_outbox').get()!.n === 0)
      for (const x of w.tabs) for (const h of x.holds.splice(0)) h.release()
      await until('nobody is connected for nothing', () => w.sockets.size === 0)
      assert.equal(w.locks.length, 0)
      // Days later, what nobody holds is gone, once the actor is synced.
      const [x] = w.tabs
      // Rows asked for by a tab that is no more come when there is a connection, and stay as long as any.
      for (const n of ['one', 'two']) {
        const release = x!.sync.actor(definition, n).hold()
        await until(
          'what was asked for has come',
          () => w.db.prepare('select count(*) as n from mofu_asked where actor = ?').get(`workspace/${n}`)!.n === 0,
        )
        release()
      }
      w.now += 8 * DAY
      for (const n of ['one', 'two']) {
        const release = x!.sync.actor(definition, n).hold()
        await until(
          'it is swept',
          () => w.kept(n, 'a').length + w.kept(n, 'b').length === 0 && w.local(n, 'a').length + w.local(n, 'b').length === 0,
        )
        release()
      }
      for (const y of [...w.tabs]) y.close()
    }),
    { numRuns: runs },
  )
  console.log(JSON.stringify(seen))
})

const steady = async () => {
  const w = new World()
  for (let i = 0; i < 5; i++)
    for (const r of ['a', 'b']) w.server('one').core.insert('lines', { id: `${r}${i}`, room: r, body: 'x' }, gen(w.made++))
  const tab = await w.open()
  const actor = tab.sync.actor(definition, 'one')
  return { w, tab, actor, a: actor.partition(lines, 'a'), b: actor.partition(lines, 'b'), none: actor.partition(lines, 'none') }
}

test('what a screen is told: loading, then ready; of an empty room ready too; unavailable where it cannot come, and what is here stays ready', async () => {
  const { w, actor, a, b, none } = await steady()
  const told: Record<string, string[]> = {
    a: [a.status.current],
    b: [b.status.current],
    none: [none.status.current],
    connection: [actor.connection.current],
  }
  for (const [name, l] of Object.entries({ a: a.status, none: none.status, connection: actor.connection }))
    l.subscribe(() => told[name]!.push(l.current))
  const release = [a.hold(), none.hold()]
  await until('both are ready', () => a.status.current === 'ready' && none.status.current === 'ready')
  await until('it is synced', () => actor.connection.current === 'synced')
  w.online = false
  for (const s of w.sockets) s.cut()
  await until('it is offline', () => actor.connection.current === 'offline')
  b.status.subscribe(() => told.b!.push(b.status.current))
  told.b!.push(b.status.current)
  release.push(b.hold())
  await until('b is unavailable', () => b.status.current === 'unavailable')
  w.online = true
  globalThis.dispatchEvent(new Event('online'))
  await until('b is ready', () => b.status.current === 'ready')
  assert.deepEqual(
    [told.a, told.b!.filter((x, i, all) => x !== all[i - 1]), told.none],
    [
      ['loading', 'ready'],
      ['loading', 'unavailable', 'loading', 'ready'],
      ['loading', 'ready'],
    ],
  )
  for (const r of release) (r(), r())
  await until('it is let go', () => w.sockets.size === 0)
  assert.equal(w.locks.length, 0)
})

test('one screen after another, held twice, and let go of and held again at once: one connection', async () => {
  const { w, actor, a, b } = await steady()
  const [first, again] = [a.hold(), a.hold()]
  await until('it is synced', () => actor.connection.current === 'synced')
  first()
  await rest()
  assert.equal(w.sockets.size, 1)
  // A lock request from the next screen can still be queued when the
  // previous screen releases its last lock. Local demand is already known.
  const grant = Promise.withResolvers<void>()
  w.beforeGrant = grant.promise
  again()
  const next = b.hold()
  next()
  const last = b.hold()
  await until('the next room arrives before the lock is granted', () => w.local('one', 'b').length === 2 || !w.sockets.size)
  assert.equal(w.sockets.size, 1, 'the connection stays open while the next lock is queued')
  grant.resolve()
  await until('the last hold is registered', () => w.locks.length === 1)
  assert.deepEqual([w.opened, w.sockets.size], [1, 1])
  last()
  await until('it is let go', () => w.sockets.size === 0)
})

test('closing a store releases both active and queued locks without closing the browser tab', async () => {
  const { w, tab, a, b, actor } = await steady()
  const first = a.hold()
  actor.presence().set('typing')
  await until('the room and presence are held', () => w.locks.length === 2)
  const grant = Promise.withResolvers<void>()
  w.beforeGrant = grant.promise
  const next = b.hold()
  tab.sync.close()
  grant.resolve()
  actor.broadcast().send('late')
  await rest()
  assert.deepEqual([w.locks.length, w.sockets.size], [0, 0])
  first()
  next()
})

test('a load with no network waits, ends with its signal and no sooner, and holds nothing after that; one that is not ended comes', async () => {
  const { w, a, b } = await steady()
  w.online = false
  const aborts = new AbortController()
  let ended: unknown = undefined as unknown
  a.loadNewest({ signal: aborts.signal }).then(
    () => (ended = 'came'),
    (e) => (ended = e),
  )
  const kept = b.loadNewest()
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(ended, undefined)
  aborts.abort(new Error('left'))
  await until('it ends', () => ended !== undefined)
  assert.equal((ended as unknown as Error).message, 'left')
  w.online = true
  globalThis.dispatchEvent(new Event('online'))
  await kept
  assert.deepEqual([w.local('one', 'a').length, w.local('one', 'b').length], [0, 2])
  await assert.rejects(a.loadNewest({ signal: AbortSignal.abort(new Error('before')) }), /before/)
  await until('it is let go', () => w.sockets.size === 0)
})

test('a room whose days are over is held again just as it would leave: it stays, and is never told to be loading', async () => {
  const { w, actor, a, b } = await steady()
  const stay = a.hold()
  await b.loadNewest()
  await until('it is synced', () => actor.connection.current === 'synced')
  await new Promise((r) => setTimeout(r, 30))
  // The days pass in steps in which the one that is held is seen to be.
  for (let i = 0; i < 7; i++) ((w.now += DAY), await new Promise((r) => setTimeout(r, 30)))
  assert.equal(w.local('one', 'b').length, 2)
  w.now += 1000
  const told: string[] = []
  const stop = b.status.subscribe(() => told.push(b.status.current))
  const release = b.hold()
  let least = 2
  for (let i = 0; i < 200; i++) ((least = Math.min(least, w.local('one', 'b').length)), await turn())
  assert.deepEqual([least, told], [2, ['ready']])
  ;(release(), stop(), stay())
})

const ended = (p: Promise<unknown>) =>
  p.then(
    () => 'came',
    (e) => {
      if (e instanceof UnavailableError) return e.reason
      throw e
    },
  )

test('access is taken while a load waits: it ends in every tab, what is here stays, can be read and written, and goes on once access is back', async () => {
  const { w, tab, actor, a, b } = await steady()
  const second = await w.open()
  const stop = [a.hold(), second.sync.actor(definition, 'one').hold()]
  await until('a is here', () => w.local('one', 'a').length === 2)
  w.online = false
  for (const s of w.sockets) s.cut()
  await until('it is offline', () => actor.connection.current === 'offline')
  const waiting = [
    b.loadNewest(),
    second.sync.actor(definition, 'one').partition(lines, 'b').loadNewest(),
    actor.loadRows(lines, [{ id: 'b0' }]),
  ].map(ended)
  assert.equal(await Promise.race([...waiting, rest()]), undefined, 'with no network they wait')
  w.may = false
  w.online = true
  globalThis.dispatchEvent(new Event('online'))
  assert.deepEqual(await Promise.all(waiting), ['noAccess', 'noAccess', 'noAccess'])
  for (const t of [tab, second]) assert.equal(t.sync.actor(definition, 'one').connection.current, 'noAccess')
  // What is here is not waited for, and what is not is said at once.
  assert.deepEqual([await ended(a.loadNewest()), await ended(b.loadNewest())], ['came', 'noAccess'])
  w.db.prepare(`insert into lines values ('mine', 'a', 'mine', 'one')`).run()
  w.commit()
  w.now += 30 * DAY
  await new Promise((r) => setTimeout(r, 60))
  assert.deepEqual([w.local('one', 'a').map((r) => r.id), w.opened], [['a3', 'a4', 'mine'], w.opened])
  assert.equal(await ended(actor.waitForPendingWrites()), 'noAccess')
  const before = w.opened
  await new Promise((r) => setTimeout(r, 60))
  assert.equal(w.opened, before, 'it is not tried again by itself')
  w.may = true
  second.sync.actor(definition, 'one').retry()
  assert.deepEqual(
    [
      await ended(second.sync.actor(definition, 'one').partition(lines, 'b').loadNewest()),
      await ended(actor.waitForPendingWrites()),
    ],
    ['came', 'came'],
  )
  assert.ok(w.server('one').db.prepare(`select 1 from lines where id = 'mine'`).get(), 'what was written meanwhile is sent')
  for (const s of stop) s()
})

for (const [says, reason] of [
  [{ type: 'refused', reason: 'ended' }, 'deleted'],
  [{ type: 'refused', reason: 'unauthenticated' }, 'unauthenticated'],
] as const)
  test(`a load of an actor that is ${reason} ends with that`, async () => {
    const { w, actor, a } = await steady()
    w.says = says
    assert.equal(await ended(a.loadNewest()), reason)
    await until('the failed load has released the actor', () => !w.locks.length && actor.connection.current === 'connecting')
    w.says = undefined
    // Nobody holds it any more: asked again, it is tried again.
    assert.equal(await ended(a.loadNewest()), 'came')
  })

test('a load waits while the server does not take this build, and comes once it does', async () => {
  const { w, actor, a } = await steady()
  w.says = { type: 'incompatible' }
  const load = ended(a.loadNewest())
  await until('the server has rejected the build', () => actor.connection.current === 'incompatible')
  assert.equal(await Promise.race([load, rest()]), undefined)
  assert.deepEqual([actor.connection.current, a.status.current], ['incompatible', 'unavailable'])
  w.says = undefined
  globalThis.dispatchEvent(new Event('online'))
  assert.equal(await load, 'came')
})

for (const by of ['that connects', 'that does not'] as const)
  test(`removed from the device by the tab ${by}: it is gone in both, loads end, and it is back only when it is held anew or tried again`, async () => {
    const { w, tab, a } = await steady()
    const second = await w.open()
    const [here, there] = [tab, second].map((t) => t.sync.actor(definition, 'one'))
    const holds = [here!.hold(), a.hold(), there!.partition(lines, 'a').hold()]
    await until('a is here', () => w.local('one', 'a').length === 2 && there!.connection.current === 'synced')
    await (by === 'that connects' ? here : there)!.removeFromDevice()
    await until('both are told', () => here!.connection.current === 'removed' && there!.connection.current === 'removed')
    assert.deepEqual(await Promise.all([here, there].map((x) => ended(x!.partition(lines, 'b').loadNewest()))), [
      'removed',
      'removed',
    ])
    w.server('one').core.insert('lines', { id: 'late', room: 'a', body: 'x' }, gen(1e6))
    await new Promise((r) => setTimeout(r, 60))
    assert.deepEqual([w.local('one', 'a'), w.sockets.size], [[], 0], 'it does not come back by itself')
    // Every screen lets go, and one is opened at once.
    for (const r of holds) r()
    await rest()
    const again = there!.partition(lines, 'a')
    const release = again.hold()
    again.status.subscribe(() => {})
    await until('it is here again', () => w.local('one', 'a').length === 2 && again.status.current === 'ready')
    release()
  })

test('a tab that is not the one connected is closed: the others are told nothing of the connection by it', async () => {
  const { w, tab, actor, a } = await steady()
  const [second, third] = [await w.open(), await w.open()]
  w.may = false
  const release = a.hold()
  const there = third.sync.actor(definition, 'one')
  await until('each is told', () =>
    [tab, second, third].every((t) => t.sync.actor(definition, 'one').connection.current === 'noAccess'),
  )
  second.close()
  await rest()
  assert.deepEqual(
    [actor.connection.current, there.connection.current, await ended(there.partition(lines, 'b').loadNewest())],
    ['noAccess', 'noAccess', 'noAccess'],
  )
  release()
})
