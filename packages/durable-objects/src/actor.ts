// A sync actor as a Durable Object: the core of @mofu-sync/server on its SQLite, its hibernating sockets and its one alarm.
// It knows tables by their names, and a definition as its manifest. What an app writes, with generated tables, is over it (index.ts).

import { expired, SessionBlocks, type Session } from './session.ts'
import type { Manifest } from '@mofu-sync/definition'
import { encoder, fromDevice } from '@mofu-sync/definition/wire'
import { clientOf, exchange, exchangeType } from './exchange.ts'
import { Events } from '@mofu-sync/server/events'
import { r2, type Answered, type Asked } from './files.ts'
import {
  Core,
  content,
  type Connection,
  type Entry,
  type FromActor,
  type Key,
  type Options,
  type Rec,
  type Sql,
  type Value,
  type Values,
} from '@mofu-sync/server'

export { Rejected, type Access, type Entry, type Key, type Told, type Value, type Values, type Write } from '@mofu-sync/server'

const DAY = 24 * 60 * 60 * 1000
const SESSION = 'mofu-session'
const IDENTITY = 'mofu-identity'
const INSTALLATION = 'mofu-installation'
/** What is left of an actor that was ended. */
export const ENDED = 'mofu-ended'
/** What an actor that ended has still to tell downstream. */
const ENDING = 'mofu-ending'

export type ActorOptions = Pick<
  Options,
  'resolutions' | 'validators' | 'formats' | 'relay' | 'connect' | 'check' | 'takes' | 'pageSize' | 'partBytes' | 'partTimeout' | 'copiesMaxBytes'
> & {
  manifest: Manifest
  /** How long a delete is remembered, in milliseconds. */
  tombstoneRetention: number
  /** Told what each transaction changed, as its last part. Where it throws, that is undone and the change stands: it is told again later. */
  changed?: (entry: Entry) => void | undefined
  /** Told the same, before: where it throws, the transaction is undone. */
  within?: (entry: Entry) => void
  /** The app's migrations, run before the actor starts. */
  migrate?: () => Promise<void>
  /** A durable queue of snapshots for other actors. */
  delivery?: { next(): number; deliver(): Promise<void> }
  /** The actor is ended, in the turn it is: what other actors have of it is owed to them as nothing. */
  ending?: () => void
  /** The bucket the bytes of attachments are kept in, and the largest one taken, in bytes. */
  attachments?: { bucket: R2Bucket; maxBytes: number }
  /** A stream the rows of these tables are told to, and how long the actor waits for more changes before it tells, in milliseconds. */
  downstream?: Omit<NonNullable<Options['downstream']>, 'actor'> & { stream: Stream; wait?: number }
}

/** A stream of K2, as a Worker is bound to one: a call stores all of its records or none. */
/**
 * A stream of K2's, as a Worker is bound to it. A call is stored whole or not at all, and one that is refused does not throw: it
 * answers that it failed, and whether the same call may be made again.
 */
export type Stream = {
  send(
    records: { content: Uint8Array; headers?: Record<string, string> }[],
  ): Promise<{ success: true } | { success: false; error: { code: number; message: string; retryable: boolean } }>
}

/**
 * How a client says the token its app gave it: a socket of a browser's can carry no header of the page's, so it is said among the
 * protocols the socket names, as `mofu.token.` and the token in base64url. Native clients set the Authorization header directly.
 */
const PROTOCOL = 'mofu'
const TOKEN = 'mofu.token.'
const offered = (request: Request) => (request.headers.get('sec-websocket-protocol') ?? '').split(',').map((p) => p.trim())
/** A socket that named protocols is told which was taken, or a browser closes it. */
const taken = (request: Request): HeadersInit => (offered(request).includes(PROTOCOL) ? { 'sec-websocket-protocol': PROTOCOL } : {})

/**
 * A request's headers as the app's sign-in reads them: where a client was given a token, it is here as `Authorization: Bearer`,
 * as it would be on any other request of that client's. A cookie, or a header the request has already, is left as it is.
 */
export function credentials(request: Request): Headers {
  const headers = new Headers(request.headers)
  const said = offered(request).find((p) => p.startsWith(TOKEN))
  if (!said || headers.has('authorization')) return headers
  try {
    const bytes = (
      Uint8Array as unknown as { fromBase64(text: string, options: { alphabet: 'base64url' }): Uint8Array }
    ).fromBase64(said.slice(TOKEN.length), { alphabet: 'base64url' })
    headers.set('authorization', `Bearer ${new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)}`)
  } catch {
    // No token that anyone gave: nobody is signed in by it.
  }
  return headers
}

/**
 * A device's request, sent on to its actor with who is asking. With nobody signed in, the device is told so: a browser is not told why
 * a socket was not opened, so it is opened, says it, and is closed.
 */
export async function toActor(
  request: Request,
  to: { actor: { fetch(request: Request): Promise<Response> }; identity: string | null; installation?: string; session?: Session },
): Promise<Response> {
  if (to.identity === null || expired(to.session)) {
    if (request.headers.get('upgrade') !== 'websocket') return new Response(null, { status: 401 })
    const { 0: theirs, 1: ours } = new WebSocketPair()
    ours.accept()
    ours.send(encoder({ tables: [] }).fromActor({ type: 'refused', reason: 'unauthenticated' }))
    ours.close(1000)
    return new Response(null, { status: 101, webSocket: theirs, headers: taken(request) })
  }
  const sent = new Request(request)
  sent.headers.delete('authorization')
  sent.headers.delete('cookie')
  if (sent.headers.has('sec-websocket-protocol')) {
    const protocols = offered(request).filter((p) => !p.startsWith(TOKEN))
    if (protocols.length) sent.headers.set('sec-websocket-protocol', protocols.join(', '))
    else sent.headers.delete('sec-websocket-protocol')
  }
  sent.headers.set(IDENTITY, encodeURIComponent(to.identity))
  // This header is a Worker-to-actor detail. Never forward a caller's claim.
  if (to.installation) sent.headers.set(INSTALLATION, encodeURIComponent(to.installation))
  else sent.headers.delete(INSTALLATION)
  if (to.session) sent.headers.set(SESSION, encodeURIComponent(JSON.stringify(to.session)))
  else sent.headers.delete(SESSION)
  return to.actor.fetch(sent)
}

/** The actor's SQLite, as the core asks for one. Rows are read as they are gone through. */
const storageSql = (storage: DurableObjectStorage): Sql => ({
  run: (query, ...params) => storage.sql.exec<Record<string, Value>>(query, ...params),
  transaction: (body) => storage.transactionSync(body),
})

/** A socket with who is at its other end, which the host keeps while the actor sleeps. */
class Socket implements Connection {
  readonly notify?: () => void
  readonly ws: WebSocket
  readonly client: string
  readonly identity: string
  private kept: Kept
  private wire: Wire
  constructor(ws: WebSocket, wire: Wire, client: string, identity: string, kept: Kept = { place: null }) {
    this.ws = ws
    this.wire = wire
    this.client = client
    this.identity = identity
    this.kept = kept
    if (kept.notifications) {
      this.notify = () => {
        if (!expired(this.kept.session) && this.ws.readyState === WebSocket.OPEN) this.ws.send('changed')
      }
    }
  }
  private keep(more: Partial<Connection>) {
    this.kept = { ...this.kept, ...more }
    this.ws.serializeAttachment({ identity: this.identity, client: this.client, ...this.kept } satisfies Attached)
  }
  get session() {
    return this.kept.session
  }
  get installation() {
    return this.kept.installation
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
  get presences() {
    return this.kept.presences
  }
  set presences(presences) {
    this.keep({ presences })
  }
  send(message: FromActor) {
    // One that has closed is told of soon enough, by `webSocketClose`.
    if (!expired(this.kept.session) && this.ws.readyState === WebSocket.OPEN) this.ws.send(this.wire.fromActor(message))
  }
  close() {
    this.ws.close(1000)
  }
}
type Wire = ReturnType<typeof encoder>
type Kept = Pick<Connection, 'installation' | 'as' | 'place' | 'presences'> & { notifications?: boolean; session?: Session }
/** One that has not been welcomed has no `client` yet, or no `as`. */
type Attached = { identity: string; client?: string } & Partial<Kept>

export class SyncActor {
  private readonly blocks: SessionBlocks
  private nextSessionExpiry = Infinity
  private ctx: DurableObjectState
  private options: ActorOptions
  private core: Core
  private events?: Events
  private sockets = new Map<WebSocket, Socket>()
  /** The alarm this has set or found, so that it is not asked for at each change. */
  private alarmAt = Infinity
  /** When it next tells downstream: a little after the first change that is not told, at once where a call left more, and later where one failed. */
  private tellAt?: number
  /** How many calls to the stream failed, one after another. */
  private failed = 0
  private wire: Wire

  constructor(ctx: DurableObjectState, options: ActorOptions) {
    this.ctx = ctx
    this.blocks = new SessionBlocks(ctx)
    this.options = options
    this.wire = encoder(options.manifest)
    // A device asks whether the connection is there, and is answered without this actor being woken.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
    if (options.downstream && ctx.id.name === undefined)
      throw new Error('an actor that tells downstream has a name: it is reached by `getByName`')
    const sql = storageSql(ctx.storage)
    const { changed, within } = options
    if (changed) this.events = new Events({ sql, core: () => this.core, changed })
    const { told } = this.events ?? {}
    this.core = new Core({
      ...options,
      downstream: options.downstream && { ...options.downstream, actor: ctx.id.name! },
      sql,
      attachments: options.attachments && { maxBytes: options.attachments.maxBytes, storage: r2(options.attachments.bucket) },
      extension: within ? (entry) => (within(entry), told?.(entry)) : told,
      newActorId: () => crypto.randomUUID(),
      now: () => Date.now(),
    })
    // Nothing is delivered to the actor until it has started.
    void ctx.blockConcurrencyWhile(async () => {
      this.alarmAt = (await ctx.storage.getAlarm()) ?? Infinity
      if (ctx.storage.kv.get(ENDED)) return this.core.destroy()
      await options.migrate?.()
      this.core.start()
      this.blocks.resume()
      this.events?.start()
      const kept: Socket[] = []
      const gone: Socket[] = []
      for (const ws of ctx.getWebSockets()) {
        const {
          identity,
          installation,
          notifications,
          session,
          client,
          as,
          place = null,
          presences,
        } = ws.deserializeAttachment() as Attached
        if (!this.blocks.valid(identity, session)) {
          this.disconnect(ws, expired(session))
          continue
        }
        if (session) this.nextSessionExpiry = Math.min(this.nextSessionExpiry, session.expiresAt)
        if (client === undefined || !as) continue
        // One that closed while the actor slept is among them: the others are still to be told that whoever was there is gone.
        ;(ws.readyState === WebSocket.OPEN ? kept : gone).push(
          this.socket(ws, client, identity, { installation, notifications, session, as, place, presences }),
        )
      }
      this.core.resume(kept, gone)
      // Do not hold the startup gate while contacting other actors. Two
      // actors may both have pending deliveries when they wake up.
      ctx.waitUntil(this.after())
    })
  }

  private socket(ws: WebSocket, client: string, identity: string, kept?: Kept): Socket {
    const socket = new Socket(ws, this.wire, client, identity, kept)
    this.sockets.set(ws, socket)
    return socket
  }

  private disconnect(ws: WebSocket, renew: boolean) {
    if (ws.readyState === WebSocket.OPEN) {
      if (!renew) ws.send(this.wire.fromActor({ type: 'refused', reason: 'unauthenticated' }))
      ws.close(renew ? 4001 : 4003, renew ? 'credential expired' : 'session ended')
    }
    this.webSocketClose(ws)
  }

  /** Revoke one login. The directory has already blocked new requests.
   * Remember it locally until the last admitted credential expires. */
  endSession(identity: string, id: string, until: number) {
    if (this.ended) return
    this.blocks.block(identity, id, until)
    for (const ws of this.ctx.getWebSockets()) {
      const login = ws.deserializeAttachment() as Attached
      if (login.identity === identity && login.session?.id === id) this.disconnect(ws, false)
    }
    this.ctx.waitUntil(this.after())
  }

  private expireSessions() {
    if (Date.now() >= this.blocks.next) this.blocks.sweep()
    if (Date.now() < this.nextSessionExpiry) return
    this.nextSessionExpiry = Infinity
    for (const ws of this.ctx.getWebSockets()) {
      const { session } = ws.deserializeAttachment() as Attached
      if (expired(session)) this.disconnect(ws, true)
      else if (session) this.nextSessionExpiry = Math.min(this.nextSessionExpiry, session.expiresAt)
    }
  }

  // ---- the Durable Object's handlers ----

  async fetch(request: Request): Promise<Response> {
    const identity = request.headers.get(IDENTITY)
    const session: Session | undefined = request.headers.has(SESSION)
      ? JSON.parse(decodeURIComponent(request.headers.get(SESSION)!))
      : undefined
    const valid = () => identity !== null && (this.ended || this.blocks.valid(decodeURIComponent(identity), session))
    if (session && !valid()) return new Response(null, { status: 401 })
    const installation = decodeURIComponent(request.headers.get(INSTALLATION) ?? '') || undefined
    if (identity !== null && request.method === 'POST' && request.headers.get('content-type') === exchangeType) {
      return exchange(request, decodeURIComponent(identity), this.core, this.wire, () => this.after(), installation, valid)
    }
    if (request.headers.get('upgrade') !== 'websocket' || identity === null)
      return new Response('a WebSocket is expected', { status: 426 })
    const { 0: theirs, 1: ours } = new WebSocketPair()
    this.ctx.acceptWebSocket(ours)
    const notifications = new URL(request.url).searchParams.has('notify')
    ours.serializeAttachment({ identity: decodeURIComponent(identity), installation, notifications, session } satisfies Attached)
    if (session && session.expiresAt < this.nextSessionExpiry) {
      this.nextSessionExpiry = session.expiresAt
      this.ctx.waitUntil(this.after())
    }
    return new Response(null, { status: 101, webSocket: theirs, headers: taken(request) })
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    try {
      // A frame of text is no message of Mofu's. `ping` is answered before it comes here.
      if (typeof message === 'string') throw new Error('a message is bytes')
      const m = fromDevice(new Uint8Array(message))
      const from = this.sockets.get(ws)
      const login = ws.deserializeAttachment() as Attached
      if (expired(login.session)) {
        this.disconnect(ws, true)
        return
      }
      if (!from && !this.blocks.valid(login.identity, login.session)) {
        this.disconnect(ws, false)
        return
      }
      if (from?.notify || (from && m.type === 'hello')) {
        ws.close(1008, 'unexpected message')
        this.webSocketClose(ws)
        return
      }
      if (m.type === 'hello') {
        const { identity, installation, notifications, session } = login
        // The HTTP client owns its batch history. Never evict it or another
        // active reader when opening an independent notification channel.
        const client = notifications ? crypto.randomUUID() : clientOf(identity, m.client)
        this.core.hello(this.socket(ws, client, identity, { installation, notifications, session, place: null }), { ...m, client })
      } else {
        if (from && m.type === 'next') this.core.next(from)
        else if (from && m.type === 'push') this.core.push(from, m)
        else if (from && m.type === 'ask') this.core.ask(from, m)
        else if (from && m.type === 'say') this.core.say(from, m)
        else if (from && m.type === 'attach') await this.core.attach(from, m)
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
    if (this.ctx.storage.kv.get(ENDED)) return this.end()
    // First, since a delete is remembered for as long as someone is still to be told of it.
    this.expireSessions()
    this.core.lapse()
    this.core.expire(Date.now() - this.options.tombstoneRetention)
    await this.core.attachments?.sweep()
    await this.tell()
    await this.after()
  }

  /** What the Worker asks before it passes the bytes of an attachment to the bucket or from it. An actor that ended has none. */
  async attachment(asked: Asked): Promise<Answered> {
    const { attachments } = this.core
    if (!attachments || this.ctx.storage.kv.get(ENDED)) return 404
    const { identity, id } = asked
    if (!this.blocks.valid(identity, asked.session)) return 401
    if (asked.ask === 'part') return attachments.part(identity, id, asked.upload, asked.part, asked.length)
    if (asked.ask === 'complete') return attachments.complete(identity, id, asked.upload, asked.marks)
    if (asked.ask === 'read') return attachments.read(identity, id)
    await attachments.gone(id, asked.upload)
    return 409
  }

  // ---- downstream ----

  /**
   * One call to the stream, and whether it stored what it was given: it says so itself, and where it does not, nothing is taken as
   * told. The same is told again later, as the rows are by then, which is no harm where it was stored after all: whoever reads
   * goes by versions. It waits a second, and each time twice as long: up to a minute where the stream may be asked again or was
   * not reached, and up to an hour where it says that asking again is no use, which is so until something outside the actor changes.
   */
  private async say(contents: Uint8Array[]): Promise<boolean> {
    let most = 60_000
    try {
      const result = await this.options.downstream!.stream.send(contents.map((content) => ({ content })))
      if (result.success) return ((this.failed = 0), true)
      console.error('mofu: the stream did not store what it was told', result.error)
      if (!result.error.retryable) most = 60 * 60_000
    } catch (e) {
      console.error('mofu: the stream could not be told', e)
    }
    this.tellAt = Date.now() + Math.min(most, 1000 * 2 ** this.failed++)
    return false
  }
  /** One call, so that devices are answered between two. */
  private async tell() {
    const next = this.core.untold && (this.tellAt ?? 0) <= Date.now() ? this.core.tellNext() : undefined
    if (!next || (next.contents.length > 0 && !(await this.say(next.contents)))) return
    this.core.tellStored(next.told)
    this.tellAt = this.core.untold ? Date.now() : undefined
  }
  /** Every row is told again, from the first. It returns at once, and the telling is the alarm's. */
  republish(): void {
    this.core.republish()
    if (!this.core.inTransaction) this.ctx.waitUntil(this.after())
  }
  /** What is left of an actor that ended: downstream is told that nothing is, and only once the stream has stored that is what the actor stored deleted. */
  private async end() {
    const last = this.ctx.storage.kv.get<Rec>(ENDING)
    if (last && this.options.downstream && !(await this.say([content(last)]))) return this.ctx.storage.setAlarm(this.tellAt!)
    // Nor does anything say whom it sent copies to, so they are told first that nothing is theirs.
    const { delivery } = this.options
    if (delivery) {
      await delivery.deliver()
      const due = delivery.next()
      if (due !== Infinity) return this.ctx.storage.setAlarm(Math.max(Date.now(), due))
    }
    try {
      // Nothing names its objects once it is gone, so they are deleted first.
      await this.core.attachments?.forget()
    } catch (e) {
      console.error('mofu: the objects of an actor that ended were not deleted', e)
      return this.ctx.storage.setAlarm(Date.now() + 60_000)
    }
    this.wipe()
  }

  /** What waits for `changed` is tried, and the alarm set for what is next. It is only ever brought forward. */
  private async after() {
    this.events?.drain()
    const { oldestDelete, lapses = Infinity } = this.core
    // Deletes are dropped a day's worth at a time, so that the actor is not woken for each.
    // While someone is being sent parts they may have to stay, so the actor looks again when that one would lapse.
    const expiry = oldestDelete === undefined || lapses < Infinity ? Infinity : oldestDelete + this.options.tombstoneRetention + DAY
    const { delivery } = this.options
    const due = delivery?.next() ?? Infinity
    const tell = this.core.untold ? (this.tellAt ??= Date.now() + (this.options.downstream!.wait ?? 1000)) : Infinity
    // An actor that ended has no tables to look in.
    const files = (!this.ctx.storage.kv.get(ENDED) && this.core.attachments?.due) || Infinity
    const now = Date.now()
    // Persist a wake-up before sending anything off-actor. HTTP and socket
    // handlers can finish independently of a slow or failed recipient.
    const next = Math.min(
      this.nextSessionExpiry,
      this.blocks.next,
      expiry,
      lapses,
      tell,
      files,
      this.events?.waits ? now + 60_000 : Infinity,
      due <= now ? now + 60_000 : due,
    )
    await this.schedule(next)
    if (delivery && due <= now && !this.ended) {
      this.ctx.waitUntil(
        delivery.deliver().then(() => {
          if (!this.ended) return this.schedule(delivery.next())
        }),
      )
    }
  }

  private async schedule(at: number) {
    if (at >= this.alarmAt) return
    this.alarmAt = at
    try {
      const set = await this.ctx.storage.getAlarm()
      // An earlier deadline may have been requested while awaiting storage.
      if (set === null || set > this.alarmAt) await this.ctx.storage.setAlarm(Math.max(Date.now(), this.alarmAt))
    } catch (error) {
      this.alarmAt = Infinity
      throw error
    }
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
    // What that leaves to be done, as after a write: another actor may be owed what this one has of theirs.
    if (!this.core.inTransaction) this.ctx.waitUntil(this.after())
  }
  /** Something said once to whoever is connected, and not stored. */
  broadcast(event: unknown): void {
    this.core.broadcast(event)
  }
  /**
   * Ends this actor, for good. Whoever is connected or connects is told so. What it stored is deleted by the alarm, all but the mark
   * that it ended, by which an actor of this name does not begin again.
   */
  destroy(): void {
    if (this.core.inTransaction) throw new Error('an actor is not ended in a transaction')
    const last = this.core.ending
    if (last) this.ctx.storage.kv.put(ENDING, last)
    this.ctx.storage.kv.put(ENDED, true)
    this.options.ending?.()
    this.core.destroy()
    this.ctx.waitUntil(this.ctx.storage.setAlarm(Date.now()))
  }
  /** Whether this actor was ended. */
  get ended(): boolean {
    return this.ctx.storage.kv.get(ENDED) === true
  }
  /** At once: where it stops before, the alarm is tried again and finds all of it. */
  private wipe() {
    const { sql, kv } = this.ctx.storage
    this.ctx.storage.transactionSync(() => {
      const tables = sql
        .exec<{ name: string }>(
          `select name from sqlite_master where type = 'table' and name not like '\\_cf%' escape '\\' and name not like 'sqlite\\_%' escape '\\'`,
        )
        .toArray()
      sql.exec('pragma defer_foreign_keys = on')
      for (const { name } of tables) sql.exec(`drop table if exists "${name.replaceAll('"', '""')}"`)
      for (const [key] of kv.list()) if (key !== ENDED) kv.delete(key)
    })
  }
  /** Several writes as one: where `body` throws none is kept. */
  transaction(body: () => void | undefined): void {
    // One inside another, or inside `changed`, is a part of it, and what comes after is the outer one's to see to.
    const inside = this.core.inTransaction
    this.core.transaction(body)
    if (!inside) this.ctx.waitUntil(this.after())
  }
  /** The version the actor is at. */
  get version() {
    return this.core.version
  }
}

/** 8 random bytes, as text. */
export const newGeneration = () => (crypto.getRandomValues(new Uint8Array(8)) as unknown as { toHex(): string }).toHex()
