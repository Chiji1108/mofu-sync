// A sync actor as a Durable Object: the core of @mofu-sync/server on its SQLite, its hibernating sockets and its one alarm.
// The app's class makes one of these in its constructor and forwards its handlers to it. The API is not yet the one
// proposed in packages/api: tables are named by text and a definition is given as its manifest.

import type { Manifest } from '@mofu-sync/definition'
import { Events } from '@mofu-sync/server/events'
import { Core, type Ask, type Connection, type Entry, type Hello, type Key, type Next, type Options, type Push, type Refused, type Sql, type Value, type Values } from '@mofu-sync/server'

export { Rejected, type Access, type Entry, type Key, type Told, type Values, type Write } from '@mofu-sync/server'

const DAY = 24 * 60 * 60 * 1000
const IDENTITY = 'mofu-identity'

export type ActorOptions = Pick<Options, 'resolutions' | 'connect' | 'check' | 'takes' | 'pageSize' | 'partBytes' | 'partTimeout' | 'copiesMaxBytes'> & {
  manifest: Manifest
  /**
   * A number kept outside the actor, read as it starts and not again: one greater than the last makes it another actor, which every
   * device takes whole. It is what an actor put back to an earlier state would need. Version 1 offers no such thing, and it is left out.
   */
  epoch?: () => Promise<number>
  /** How long a delete is remembered, in milliseconds. */
  tombstoneRetention: number
  /** Told what each transaction changed, as its last part. */
  changed?: (entry: Entry) => void | undefined
}

/**
 * A device's request, sent on to its actor with who is asking. With nobody signed in, the device is told so: a browser is not told why
 * a socket was not opened, so it is opened, says it, and is closed.
 */
export async function toActor(request: Request, to: { actor: { fetch(request: Request): Promise<Response> }; identity: string | null }): Promise<Response> {
  if (to.identity === null) {
    if (request.headers.get('upgrade') !== 'websocket') return new Response(null, { status: 401 })
    const { 0: theirs, 1: ours } = new WebSocketPair()
    ours.accept()
    ours.send(JSON.stringify({ type: 'refused', reason: 'unauthenticated' } satisfies Refused))
    ours.close(1000)
    return new Response(null, { status: 101, webSocket: theirs })
  }
  const sent = new Request(request)
  sent.headers.set(IDENTITY, encodeURIComponent(to.identity))
  return to.actor.fetch(sent)
}

/** The actor's SQLite, as the core asks for one. Rows are read as they are gone through. */
const storageSql = (storage: DurableObjectStorage): Sql => ({
  run: (query, ...params) => storage.sql.exec<Record<string, Value>>(query, ...params),
  transaction: (body) => storage.transactionSync(body),
})

/** A socket with who is at its other end, which the host keeps while the actor sleeps. */
class Socket implements Connection {
  readonly ws: WebSocket
  readonly client: string
  readonly identity: string
  private kept: Pick<Connection, 'as' | 'place'>
  constructor(ws: WebSocket, client: string, identity: string, kept: Pick<Connection, 'as' | 'place'> = { place: null }) {
    this.ws = ws
    this.client = client
    this.identity = identity
    this.kept = kept
  }
  private keep(more: Partial<Connection>) {
    this.kept = { ...this.kept, ...more }
    this.ws.serializeAttachment({ identity: this.identity, client: this.client, ...this.kept } satisfies Attached)
  }
  get as() {
    return this.kept.as
  }
  set as(as) {
    this.keep({ as })
  }
  get place() {
    return this.kept.place
  }
  set place(place) {
    if (place !== null || this.kept.place !== null) this.keep({ place })
  }
  send(message: string) {
    // One that has closed is told of soon enough, by `webSocketClose`.
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(message)
  }
  close() {
    this.ws.close(1000)
  }
}
/** One that has not been welcomed has no `client` yet, or no `as`. */
type Attached = { identity: string; client?: string } & Partial<Pick<Connection, 'as' | 'place'>>

export class SyncActor {
  private ctx: DurableObjectState
  private options: ActorOptions
  private core: Core
  private events?: Events
  private sockets = new Map<WebSocket, Socket>()
  /** The alarm this has set or found, so that it is not asked for at each change. */
  private alarmAt = Infinity

  constructor(ctx: DurableObjectState, options: ActorOptions) {
    this.ctx = ctx
    this.options = options
    const sql = storageSql(ctx.storage)
    const { changed } = options
    if (changed) this.events = new Events({ sql, core: () => this.core, changed })
    this.core = new Core({
      ...options, sql, extension: this.events?.told,
      newActorId: () => crypto.randomUUID(), now: () => Date.now(),
    })
    // Nothing is delivered to the actor until it knows which life of it this is.
    void ctx.blockConcurrencyWhile(async () => {
      const epoch = (await options.epoch?.()) ?? 0
      const another = this.core.start(epoch)
      this.events?.start()
      const kept: Socket[] = []
      for (const ws of ctx.getWebSockets()) {
        // One the actor closed is among them until the other end has answered.
        if (ws.readyState !== WebSocket.OPEN) continue
        const { identity, client, as, place = null } = ws.deserializeAttachment() as Attached
        if (another) ws.close(1012, 'restored')
        else if (client !== undefined && as) kept.push(this.socket(ws, client, identity, { as, place }))
      }
      this.core.resume(kept)
      this.alarmAt = (await ctx.storage.getAlarm()) ?? Infinity
      await this.after()
    })
  }

  private socket(ws: WebSocket, client: string, identity: string, kept?: Pick<Connection, 'as' | 'place'>): Socket {
    const socket = new Socket(ws, client, identity, kept)
    this.sockets.set(ws, socket)
    return socket
  }

  // ---- the Durable Object's handlers ----

  fetch(request: Request): Response {
    const identity = request.headers.get(IDENTITY)
    if (request.headers.get('upgrade') !== 'websocket' || identity === null) return new Response('a WebSocket is expected', { status: 426 })
    const { 0: theirs, 1: ours } = new WebSocketPair()
    this.ctx.acceptWebSocket(ours)
    ours.serializeAttachment({ identity: decodeURIComponent(identity) } satisfies Attached)
    return new Response(null, { status: 101, webSocket: theirs })
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    try {
      const m = JSON.parse(message as string) as Hello | Push | Next | Ask
      if (m.type === 'hello') {
        const { identity } = ws.deserializeAttachment() as Attached
        this.core.hello(this.socket(ws, m.client, identity), m)
      } else {
        const from = this.sockets.get(ws)
        if (from && m.type === 'next') this.core.next(from)
        else if (from && m.type === 'push') this.core.push(from, m)
        else if (from && m.type === 'ask') this.core.ask(from, m)
      }
    } catch (e) {
      // Nothing of it was kept. The device is told by the socket closing, and sends it again when it is back.
      console.error(e)
      ws.close(1011, 'failed')
      this.webSocketClose(ws)
    }
    await this.after()
  }

  webSocketClose(ws: WebSocket): void {
    const socket = this.sockets.get(ws)
    if (socket) this.core.closed(socket)
    this.sockets.delete(ws)
  }

  /** What is due of Mofu's. The app's own work goes beside it, in the class's handler. */
  async alarm(): Promise<void> {
    this.alarmAt = Infinity
    // First, since a delete is remembered for as long as someone is still to be told of it.
    this.core.lapse()
    this.core.expire(Date.now() - this.options.tombstoneRetention)
    await this.after()
  }

  /** What waits for `changed` is tried, and the alarm set for what is next. It is only ever brought forward. */
  private async after() {
    this.events?.drain()
    const { oldestDelete, lapses = Infinity } = this.core
    // Deletes are dropped a day's worth at a time, so that the actor is not woken for each.
    // While someone is being sent parts they may have to stay, so the actor looks again when that one would lapse.
    const expiry = oldestDelete === undefined || lapses < Infinity ? Infinity : oldestDelete + this.options.tombstoneRetention + DAY
    const next = Math.min(expiry, lapses, this.events?.waits ? Date.now() + 60_000 : Infinity)
    if (next >= this.alarmAt) return
    this.alarmAt = next
    const set = await this.ctx.storage.getAlarm()
    if (set === null || set > next) await this.ctx.storage.setAlarm(next)
  }

  // ---- the app's own writes ----

  insert(table: string, values: Values, sentTo?: { exclude?: string[]; include?: string[] }) {
    this.transaction(() => this.core.insert(table, values, newGeneration(), sentTo))
  }
  update(table: string, key: Key, values: Values, amounts?: Record<string, number>) {
    this.transaction(() => this.core.update(table, key, values, amounts))
  }
  delete(table: string, key: Key) {
    this.transaction(() => this.core.delete(table, key))
  }
  restartColumns(table: string, key: Key, values: Values) {
    this.transaction(() => this.core.restartColumns(table, key, values))
  }
  /**
   * Says that what an identity may do has changed. `connect` is asked again for each of its connections, and one that may not stay is
   * closed. Said in the transaction that changes it, it is done where that commits and only there, before anything more is sent. Left
   * out, whoever is connected goes on being sent what is written until their connection ends.
   */
  recheck(identity: string): void {
    this.core.recheck(identity)
  }
  /** Several writes as one: where `body` throws none is kept. */
  transaction(body: () => void | undefined): void {
    // One inside another, or inside `changed`, is a part of it, and what comes after is the outer one's to see to.
    const inside = this.core.inTransaction
    this.core.transaction(body)
    if (!inside) this.ctx.waitUntil(this.after())
  }
  /** The moment the actor is at. */
  get version() {
    return { epoch: this.core.epoch, version: this.core.version }
  }
}

/** 8 random bytes, as text. */
export const newGeneration = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(8))))
