import { afterEach } from 'node:test'
import { getEventListeners } from 'node:events'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import type { Manifest } from '@mofu-sync/definition'
import { Host, until } from '../../durable-objects/test/host.ts'
import { manifest } from '../../durable-objects/test/manifest.ts'
import type { Connection, FailedChange } from '../src/index.ts'
import type { Transactions } from '../src/device.ts'
import { mofu, type Mofu } from '../src/mofu.ts'
import { schema } from './tables.ts'
import { definitionOf, nodeDatabase } from './node.ts'

// Node has no window to hear of a network.
const window = new EventTarget()
Object.assign(globalThis, {
  addEventListener: window.addEventListener.bind(window),
  removeEventListener: window.removeEventListener.bind(window),
  dispatchEvent: window.dispatchEvent.bind(window),
})

const folder = mkdtempSync(`${tmpdir()}/mofu-client-`)
const running: { stop(): Promise<void> | void }[] = []
// Clean up independent replicas after each case. A closed store must
// detach from the page even when the next case reuses the same window.
afterEach(async () => {
  for (const r of running.splice(0).reverse()) await r.stop()
  assert.equal(getEventListeners(window, 'pagehide').length, 0)
  assert.equal(getEventListeners(window, 'online').length, 0)
})
export const stopAll = () => rmSync(folder, { recursive: true })
let n = 0
/** A server of its own. */
export const host = async (limits?: object) => {
  const h = new Host(mkdtempSync(`${folder}/h${n++}-`))
  await h.start()
  running.push(h)
  if (limits) await h.tell('mode', { mode: 'well', limits }).catch(() => {})
  return h
}

export { lines, marks, tasks } from './tables.ts'
export type Failed = FailedChange<typeof schema>

/** An app on a device, with its database and what it was told. */
export class App {
  db = new DatabaseSync(':memory:')
  sync!: Mofu
  /** How long the app's part of a transaction may take before the client says so. */
  slow = 5000
  status: Connection[] = []
  failed: Failed[] = []
  sockets = 0
  messages = 0
  /** What it says from now on does not arrive: the connection is gone, and the device does not know yet. A connection made after that is another, and is heard. */
  lost = false
  /** There is no network. */
  away = false
  /** How often it asks whether the connection is there, where that is not the client's own half minute. */
  beat?: number
  ws?: WebSocket
  private holding?: () => void
  private heard = new Set<() => void>()
  /** Who is signed in at the server, and whose the database is. */
  as: string
  /** What the app gives the client to say who it is, where it gives anything. */
  token?: () => Promise<string | null>
  identity: string
  host: Host
  constructor(host: Host, as: string) {
    this.host = host
    this.as = this.identity = as
    this.db.exec(
      `create table tasks (id text primary key not null, title text not null, state text not null default 'open', votes integer not null default 0, workspace text, draft integer); create table lines (id text primary key not null, room text not null, body text not null, workspace text); create table marks (line text not null, who text not null, workspace text, primary key (line, who))`,
    )
    running.push({ stop: () => this.sync?.close() })
  }
  /** The client hears of what it commits itself too, as in a browser. */
  private told({ transaction }: Transactions): Transactions {
    const written = () => this.db.prepare('select total_changes() as n').get()!.n
    return {
      transaction: async <T>(body: Parameters<typeof transaction<T>>[0]) => {
        const before = written()
        const made = await transaction(body)
        if (written() !== before) for (const l of this.heard) setImmediate(l)
        return made
      },
    }
  }
  async open(of: Manifest = manifest, deaf = false, next: { schema?: typeof schema; migrate?(): Promise<unknown> } = {}) {
    this.sync?.close()
    this.sync = (await mofu(
      {
        realtime: true,
        identity: this.identity,
        database: {
          ...this.told(nodeDatabase(() => this.db)),
          committed: (l) => (this.heard.add(l), () => void this.heard.delete(l)),
          alone: (run) => run(),
        },
        schema,
        definitions: [definitionOf(of.tables)],
        server: 'wss://mofu',
        ...(this.token && { token: this.token }),
        ...next,
      },
      {
        timing: { linger: 0, look: 100, slow: this.slow, ...(this.beat && { beat: this.beat }) },
        socket: (_, protocols) => {
          if (this.away) throw new Error('no network')
          this.sockets++
          this.lost = false
          // With a token the address says nobody: who asks is what the token says.
          const ws = (this.ws = new WebSocket(`ws://${this.host.at}/?as=${protocols ? '' : this.as}`, protocols))
          ws.addEventListener('message', () => this.messages++)
          const send = ws.send.bind(ws)
          ws.send = (data) => void (this.lost || send(data))
          return ws
        },
      },
    )) as unknown as Mofu
    if (!deaf) this.sync.onFailedChange((f) => this.failed.push(f as Failed))
    const { connection } = this.actor
    connection.subscribe(() => this.status.push(connection.current))
    this.holding = undefined
    return this
  }
  /** The ids of the actors that have not answered something. */
  get pending() {
    return this.sync.pending.current.map((p) => p.id)
  }
  get actor() {
    return this.sync.actor(definitionOf(manifest.tables), 'one')
  }
  /** Held, and with a network or without: what the tests before said by connecting. */
  get one() {
    const { actor } = this
    return Object.assign(Object.create(actor) as typeof actor, {
      waitForPendingWrites: actor.waitForPendingWrites.bind(actor),
      partition: actor.partition.bind(actor),
      loadRows: actor.loadRows.bind(actor),
      connect: async () => {
        this.away = false
        if (['noAccess', 'deleted', 'unauthenticated', 'localConflict'].includes(this.now!)) actor.retry()
        this.holding ??= actor.hold()
        globalThis.dispatchEvent(new Event('online'))
      },
      disconnect: async () => {
        this.away = true
        this.ws?.close()
        this.ws?.dispatchEvent(new Event('close'))
        await until('it is away', () => this.now !== 'synced' && this.now !== 'syncing')
      },
    })
  }
  write(query: string, ...params: (string | number)[]) {
    this.db.prepare(query).run(...params)
    for (const l of this.heard) l()
  }
  lines(room = 'a') {
    return this.db
      .prepare(
        'select l.id from lines l join mofu_rows r on r."table" = \'lines\' and r."key" = quote(l.id) where room = ? order by r.arrival',
      )
      .all(room)
      .map((r) => r.id as string)
  }
  make(id: string, title = id) {
    this.write(`insert into tasks (id, title, workspace) values (?, ?, 'one')`, id, title)
  }
  /** Outcomes the app has not dealt with. */
  get kept() {
    return this.db.prepare('select count(*) as n from mofu_outcomes').get()!.n as number
  }
  get now() {
    return this.status.at(-1)
  }
  get rows() {
    return this.db
      .prepare('select id, title, state, votes from tasks order by id')
      .all()
      .map((r) => ({ ...r }))
  }
  synced = () => until(`${this.as} is synced`, () => this.now === 'synced')
}
