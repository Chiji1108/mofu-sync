// What an app is given: its sync actors, connected for as long as it wants them so. The rules are the device's
// (device.ts); here are its sockets, and who is told what.

import { retryDelay } from './retry.ts'
import { relayed, relayMax, type Definition } from '@mofu-sync/definition'
import { exchangeType, frame, frames } from '@mofu-sync/definition/exchange'
import { encoder, fromActor } from '@mofu-sync/definition/wire'
import type { Ask, Attach, Next, Push, Say, Value, Values } from '@mofu-sync/server'
import { checkInterval, PendingChangesError, UnavailableError } from './options.ts'
export { PendingChangesError, UnavailableError } from './options.ts'
import { Attachments } from './attachments.ts'
import { ClientUnconfirmed, Device, type Run, type Transactions, type OperationOutcome, type Part, type Pending, type Session } from './device.ts'
import { OutOfStep, type Place, type Ranges } from './rows.ts'
import { Tables } from './schema.ts'
import type * as Api from './types.ts'
import type { Connection, Failure, HeldRange, Live, Options, Status, Stopped, Tabs, Waiting } from './types.ts'

/** For one that has its database to itself: a phone, or a test. */
export function alone(): Tabs {
  const names = new Map<object, string>()
  const listeners = new Set<(what: any) => void>()
  return {
    hold: (name) => {
      const own = {}
      names.set(own, name)
      return () => void names.delete(own)
    },
    held: async () => new Set(names.values()),
    say: (what) =>
      void queueMicrotask(() => {
        for (const l of [...listeners]) l(what)
      }),
    listen: (l) => (listeners.add(l), () => void listeners.delete(l)),
  }
}

/** What only a test says. */
export type Internals = {
  socket?(url: string, protocols?: string[]): WebSocket | Promise<WebSocket>
  /** A request for an attachment. */
  fetch?(url: string, init: RequestInit): Promise<Response>
  timing?: Partial<Timing>
}
/** How long a connection is kept after the last who held it, how often it is looked what is still held, how often a connection is asked whether it is there, the clock, and how long the app's part of a transaction may take before it is said. */
type Timing = { linger: number; look: number; beat: number; now(): number; slow: number }

const stops = new Set<string>(['unauthenticated', 'noAccess', 'deleted', 'removed', 'localConflict'])
class Watched<T> {
  value: T
  constructor(value: T) {
    this.value = value
  }
  private listeners = new Set<(value: T) => void>()
  set(value: T) {
    if (JSON.stringify(value) === JSON.stringify(this.value)) return
    this.value = value
    for (const l of [...this.listeners]) l(value)
  }
  hear = (changed: () => void): (() => void) => {
    const own = () => changed()
    this.listeners.add(own)
    return () => void this.listeners.delete(own)
  }
  get live(): Live<T> {
    const own = this
    return {
      get current() {
        return own.value!
      },
      subscribe: own.hear,
    }
  }
}

/** Resolve relative paths once, before installing migrations or claiming a file.
 * Plaintext transport is limited to disposable local development. */
function syncRoute(server: string) {
  const url = new URL(server, globalThis.location?.href)
  if (url.protocol === 'ws:') url.protocol = 'http:'
  if (url.protocol === 'wss:') url.protocol = 'https:'
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (
    !url.hostname ||
    url.username ||
    url.password ||
    /[?#]/.test(url.href) ||
    !(url.protocol === 'https:' || (local && url.protocol === 'http:'))
  )
    throw new Error('Use an HTTPS sync route without credentials, query or fragment')
  return url.href.replace(/\/$/, '')
}

/** Install a generated schema. Unowned files accept their first account
 * on sign-in. A failed migration restores the account and every trigger. */
export async function installSchema<S extends object, X = unknown>(
  options: Omit<Options<S, readonly Definition[], X>, 'migrate' | 'server' | 'identity' | 'schema'> & {
    schema: S
    migrate(sql: Run): Promise<void>
    installed?(sql: Run): Promise<void>
    identity?: string
    server?: string
  },
): Promise<Api.Mofu<S, readonly Definition[], X> | undefined> {
  const { database, schema, definitions, formats, identity = '' } = options
  const server = options.server === undefined ? undefined : syncRoute(options.server)
  if (server && !identity) throw new Error('Provide an identity when connecting to a server')
  checkInterval(options.pollInterval)
  const tables = new Tables(schema, definitions)
  const device = new Device(database, { identity, definitions, formats })
  await database.transaction(async (sql, tx) => {
    const scope: Transactions = { transaction: (body) => body(sql, tx) }
    await device.prepare(tables.form, scope, true)
    await options.migrate(sql)
    await device.start(crypto.randomUUID(), { tables: tables.form }, scope)
    await options.installed?.(sql)
  })
  if (!server) return
  return new Mofu(device, tables, { ...options, migrate: undefined, server, identity }, {}) as unknown as Api.Mofu<
    S,
    readonly Definition[],
    X
  >
}

/** Runs the app's migrations, and makes Mofu's tables and triggers match the app's tables. It does not wait for a connection. */
export async function mofu<S, const D extends readonly Definition[], X = unknown>(
  options: Options<S, D, X>,
  internals: Internals = {},
): Promise<Api.Mofu<S, D, X>> {
  const { database, definitions, formats, identity, migrate } = options
  const server = syncRoute(options.server)
  checkInterval(options.pollInterval)
  const tables = new Tables(options.schema as object, definitions)
  const device = new Device(database, { identity, definitions, formats, now: internals.timing?.now, slow: internals.timing?.slow })
  await device.prepare(tables.form)
  await migrate?.()
  await device.start(crypto.randomUUID(), { tables: tables.form })
  return new Mofu(
    device,
    tables,
    { ...options, server } as unknown as Options<object, readonly Definition[]>,
    internals,
  ) as unknown as Api.Mofu<S, D, X>
}

export class Mofu {
  /** @internal */ readonly device: Device
  /** @internal */ readonly tables: Tables
  /** @internal */ readonly options: Options<object, readonly Definition[]>
  /** @internal */ readonly internals: Internals
  /** @internal This one, of those that have the database open, sends and receives. */ sends = false
  private actors = new Map<string, Actor>()
  private waiting = new Set<(pending: Pending) => Promise<void>>()
  /** What is told of rows, looked at when the app's queries are. */
  private showing = new Set<() => Promise<void>>()
  private shown = false
  private waits = new Watched<{ kind: string; id: string }[]>([])
  /** The sync actors this device has something for that they may not have: those not connected too. */
  readonly pending = this.waits.live
  private listeners = new Set<(failed: object, tx: unknown) => unknown>()
  private telling = false
  private tellAgain = false
  /** Those a listener failed on. They are told again to one that listens anew, or when the app is next opened. */
  private failed = new Set<number>()
  private looking = false
  private again = false
  private stop: (() => void)[] = []
  /** @internal */ readonly tabs: Tabs
  /** @internal */ readonly timing: Timing
  /** @internal What is held, as it was last looked at. */ held = new Set<string>()

  /** @internal */
  constructor(device: Device, tables: Tables, options: Options<object, readonly Definition[]>, internals: Internals) {
    this.device = device
    this.tables = tables
    this.options = options
    this.internals = internals
    this.stop.push(options.database.committed(() => ((this.shown = true), this.look())))
    this.tabs = options.database.tabs ?? alone()
    this.timing = { linger: 5000, look: 15_000, beat: 30_000, now: Date.now, slow: 5000, ...internals.timing }
    this.stop.push(this.tabs.listen((m) => this.hear(m)))
    // Of a tab that was killed nobody is told.
    const every = setInterval(() => this.look(), this.timing.look)
    ;(every as { unref?(): void }).unref?.()
    this.stop.push(() => clearInterval(every))
    this.tabs.say({ who: true })
    // The others are told at once that nobody is here any more, where the browser lets it be said.
    const leaves = () => this.tabs.say({ gone: this.tab })
    globalThis.addEventListener?.('pagehide', leaves)
    this.stop.push(() => globalThis.removeEventListener?.('pagehide', leaves))
    const online = () => this.reconnect()
    globalThis.addEventListener?.('online', online)
    this.stop.push(() => globalThis.removeEventListener?.('online', online))
    const closed = new Promise<void>((done) => this.stop.push(done))
    let over = false
    this.stop.push(() => (over = true))
    void options.database.alone(async () => {
      if (over) return
      this.sends = true
      // What the one before said of its connections is over.
      for (const a of this.actors.values()) a.drop('connecting')
      this.tabs.say({ leads: true })
      this.look()
      void this.tell()
      await closed
    })
    this.look()
  }

  /** The sync actor of this kind and this id. This alone connects to nothing and stores nothing. */
  actor({ manifest }: Definition, id: string): Actor {
    if (!id || id === '.' || id === '..' || id.includes('\0') || !id.isWellFormed()) throw new Error('Invalid sync actor id')
    if (!this.options.definitions.some((d) => d.manifest.actor === manifest.actor))
      throw new Error(`"${manifest.actor}" is not among the \`definitions\``)
    return this.named(`${manifest.actor}/${id}`)
  }
  private named(name: string): Actor {
    let actor = this.actors.get(name)
    if (!actor) this.actors.set(name, (actor = new Actor(this, name)))
    return actor
  }

  /**
   * The changes the server did not apply, one at a time. The listener runs in a transaction that also forgets the change:
   * what it writes through `tx` is kept if and only if the app is not told of that change again. Of several tabs, the one
   * that sends is told.
   */
  onFailedChange(listener: (failed: object, tx: unknown) => unknown): () => void {
    const own = (failed: object, tx: unknown) => listener(failed, tx)
    this.listeners.add(own)
    this.failed.clear()
    void this.tell()
    return () => void this.listeners.delete(own)
  }

  /** @internal The database was found to be a copy of another, or an earlier one. It goes on as a new client, and what it had not heard of is handed back. */
  async anew(): Promise<void> {
    for (const a of this.actors.values()) a.drop('connecting')
    await this.device.startAsNewClient(crypto.randomUUID())
    this.reconnect()
    this.look()
  }

  /** Disconnects from everything, and lets another tab send and receive. The database stays open. */
  close() {
    this.closed = true
    this.lifetime.abort()
    this.showing.clear()
    this.sends = false
    for (const a of this.actors.values()) a.dispose()
    for (const release of this.localHolds.keys()) release()
    this.here?.()
    this.here = undefined
    for (const stop of this.stop.splice(0)) stop()
  }

  /** Tells what has not been told, for as long as there is any. */
  private async tell() {
    this.tellAgain = true
    if (this.telling) return
    this.telling = true
    try {
      while (this.tellAgain && !this.closed) {
        this.tellAgain = false
        const next = (await this.device.outcomes()).find((o) => !this.failed.has(o.id))
        // Looked at after the read, for those who listened may have left meanwhile: told to nobody, it would be lost.
        if (!next || !this.sends || this.listeners.size === 0) continue
        this.tellAgain = true
        try {
          const failed = this.say(next)
          await this.device.deal(next.id, async (tx) => {
            // The transaction may have waited for another, and those who listened may have left meanwhile.
            const listeners = [...this.listeners]
            if (!this.sends || listeners.length === 0) return false
            await Promise.all(listeners.map(async (l) => l(failed, tx)))
            return true
          })
        } catch (e) {
          this.failed.add(next.id)
          report(e)
        }
      }
    } catch (e) {
      report(e)
    } finally {
      this.telling = false
    }
  }
  /** What came of an operation, as the app has its tables. */
  private say({ id, actor, table, key, change, values, outcome }: OperationOutcome): object {
    const of = refOf(actor)
    const failure: Failure =
      outcome.kind === 'rejected'
        ? { kind: 'rejected', reason: outcome.reason ?? '' }
        : { kind: ({ gone: 'rowDeleted', removed: 'unknown', reset: 'notSent' } as const)[outcome.kind] }
    return {
      id,
      actor: of,
      change,
      failure,
      ...this.tables.row(table, key, values, change === 'insert' ? { [of.kind]: of.id } : {}),
    }
  }
  private reconnect() {
    for (const a of this.actors.values()) a.begin()
  }

  private closed = false
  /** @internal */ readonly lifetime = new AbortController()
  /** @internal This tab, among those that share the connection. */
  readonly tab = crypto.randomUUID()
  private here?: () => void
  private readonly localHolds = new Map<() => void, readonly string[]>()
  /** A tab says how it is connected, or asks, or something is held or let go there. */
  private hear(m: Heard) {
    for (const [name, c] of (!this.sends && m.connection) || []) this.named(name).heard(c)
    if (m.refreshed) this.named(m.refreshed[0]).refreshed(m.refreshed[1])
    if (m.said) this.named(m.said[0]).told(m.said[1], m.said[2])
    if (m.event) this.named(m.event[0]).happened(m.event[1], m.event[2])
    if (m.leads) for (const a of this.actors.values()) a.sayAgain()
    if (m.files) {
      this.named(m.files[0]).attachments.heard(m.files[1])
      this.shown = true
      this.look()
    }
    if (!this.sends) return void (m.held && this.look())
    if (m.who) {
      this.tabs.say({ connection: [...this.actors].map(([name, a]) => [name, a.connection.current]) })
      for (const a of this.actors.values()) a.tellOthers()
    }
    if (m.speak) this.named(m.speak[0]).speak(m.speak[1], m.speak[2])
    if (m.gone) for (const a of this.actors.values()) a.silence((tab) => tab === m.gone)
    if (m.retry) this.named(m.retry).again()
    if (m.removed) this.named(m.removed).removed()
    if (m.held) this.look()
  }
  /** @internal Something is said of this tab: the one that connects says it for as long as this one is here. */
  speak(name: string, what: Spoken) {
    if (this.closed) return
    this.here ??= this.tabs.hold(`tab:${this.tab}`)
    this.tabs.say({ speak: [name, this.tab, what] } satisfies Heard)
  }
  /** @internal */
  hold(names: string[]): () => void {
    if (this.closed) return () => {}
    const held = names.map((n) => this.tabs.hold(n))
    const release = () => {
      if (!this.localHolds.delete(release)) return
      for (const drop of held) drop()
      if (!this.closed) this.tabs.say({ held: true })
    }
    this.localHolds.set(release, names)
    this.tabs.say({ held: true })
    if (this.sends) this.look()
    return release
  }
  /** @internal Something was written, or was answered: it is sent, and who waits for it is told. */
  look() {
    if (this.closed) return
    this.again = true
    if (this.looking) return
    this.looking = true
    void (async () => {
      while (this.again && !this.closed) {
        this.again = false
        // Only complete waits that existed before this snapshot. Acknowledgements
        // committed after it will be published and delivered in the next pass.
        const waiting = [...this.waiting]
        const { pending, files } = await this.device.queues()
        if (this.closed) return
        this.waits.set([...new Set([...pending.keys(), ...files.keys()])].map(refOf))
        const held = await this.tabs.held()
        if (this.closed) return
        // Web Locks are granted asynchronously. When screens switch, the
        // old lock can disappear before this tab's next one becomes visible.
        this.held = new Set(held)
        for (const names of this.localHolds.values()) for (const name of names) this.held.add(name)
        // Connected are those that are held, and those with something to send.
        if (this.sends) {
          for (const a of this.actors.values()) a.silence((tab) => !this.held.has(`tab:${tab}`))
          const names = [...this.held].flatMap((n) =>
            n.startsWith('tab:') ? [] : [JSON.parse(n) as [string, string?, Value?, string?]],
          )
          const parts = names.flatMap(([actor, table, partition]) => (table ? [{ actor, table, partition: partition! }] : []))
          // Connected too are those with a file still to be sent.
          const sending = [...files].flatMap(([actor, unsent]) => (unsent ? [actor] : []))
          const wanted = new Set([...names.map(([actor]) => actor), ...pending.keys(), ...sending])
          const requests = new Map<string, string[]>()
          for (const [name, , , ticket] of names)
            if (ticket) {
              const here = requests.get(name) ?? []
              here.push(ticket)
              requests.set(name, here)
            }
          for (const name of new Set([...wanted, ...this.actors.keys()])) {
            const actor = this.named(name)
            actor.requests(requests.get(name) ?? [])
            actor.want(wanted.has(name))
          }
          for (const [name, a] of this.actors)
            a.look(
              pending.has(name),
              parts.filter((p) => p.actor === name),
            )
        }
        for (const w of waiting) {
          if (this.closed) return
          await w(pending)
        }
        if (this.shown) {
          this.shown = false
          for (const w of [...this.showing]) {
            if (this.closed) return
            if (this.showing.has(w)) await w()
          }
        }
        void this.tell()
      }
      // In one step with finding that nobody asked again.
      this.looking = false
    })().catch((e) => {
      this.looking = false
      report(e)
    })
  }
  /** @internal What is found of the rows, and again each time the app's queries are told of a commit. */
  watch<T>(first: T, find: () => Promise<T>): Live<T> {
    const found = new Watched<T>(first)
    const look = async () => {
      if (this.closed) return
      const value = await find()
      if (!this.closed) found.set(value)
    }
    let n = 0
    return {
      get current() {
        return found.value
      },
      subscribe: (changed) => {
        const stop = found.hear(changed)
        if (n++ === 0) this.showing.add(look)
        void look().catch(report)
        let over = false
        return () => {
          if (over) return
          over = true
          stop()
          if (--n === 0) this.showing.delete(look)
        }
      },
    }
  }
  /** @internal Waits until there is something to say, which is looked for now and each time something was written or received. */
  until<T>(find: (pending: Pending) => Promise<T | undefined>, deadline?: AbortSignal): Promise<T> {
    const signal = deadline ? AbortSignal.any([deadline, this.lifetime.signal]) : this.lifetime.signal
    return new Promise((resolve, reject) => {
      const end = () => {
        this.waiting.delete(look)
        signal.removeEventListener('abort', aborted)
      }
      const aborted = () => (end(), reject(signal.reason))
      const look = async (pending: Pending) => {
        if (signal.aborted) return
        try {
          const found = await find(pending)
          if (found !== undefined) (end(), resolve(found))
        } catch (e) {
          ;(end(), reject(e))
        }
      }
      this.waiting.add(look)
      signal.addEventListener('abort', aborted)
      // It may have happened since it was asked.
      if (signal.aborted) aborted()
      else this.look()
    })
  }
}

const range = ([after, through]: Ranges[number]): HeldRange => ({ after, through, hasOlder: after > 0, hasNewer: through !== null })
const refOf = (name: string) => ({ kind: name.slice(0, name.indexOf('/')), id: name.slice(name.indexOf('/') + 1) })
/** What a tab says of itself, or says once. */
type Spoken = { presence: unknown } | { event: unknown }
/** The server passes over what is larger, and the app would not know. What every tab says together may still be. */
const fitsRelay = (value: unknown) => {
  if (relayed(value) > relayMax) throw new RangeError(`what is relayed is ${relayMax.toLocaleString('en')} bytes of JSON at most`)
}
type Heard = {
  who?: true
  held?: true
  leads?: true
  retry?: string
  removed?: string
  gone?: string
  connection?: [string, Connection][]
  refreshed?: [name: string, tickets: string[]]
  speak?: [actor: string, tab: string, what: Spoken]
  /** What was heard of one who is connected, by the connection and who speaks on it: null where they are gone. With neither, nobody is known to be there. */
  said?: [actor: string, who?: string, what?: Other | null]
  event?: [actor: string, event: unknown, from: string | null]
  /** Something changed of an actor's attachments, or of one of them: what is shown of them is looked at again. */
  files?: [actor: string, id?: string]
}
type Other = { identity: string; value: unknown }
/** Where a screen says where it is many times a second, so often is it sent, in milliseconds. The last is always sent. */
const EVERY = 250
const report = (e: unknown) => console.error('mofu:', e)

/** One sync actor, as this device has it. */
export class Actor {
  /** Its kind and its id. */
  readonly name: string
  readonly id: string
  private mofu: Mofu
  private wanted = false
  private ws?: WebSocket
  /** What writes its messages as a socket carries them. */
  private written?: ReturnType<typeof encoder>
  private session?: Session
  private opening = false
  private tries = 0
  private retryAt = 0
  private timer?: ReturnType<typeof setTimeout>
  private linger?: ReturnType<typeof setTimeout>
  /** Asks the connection whether it is there, and how many times it has asked since anything was heard. */
  private beat?: ReturnType<typeof setInterval>
  private unheard = 0
  /** The server said no, or it was removed from the device: not tried until it is held anew, or the app says so. */
  private stopped = false
  private state = new Watched<Connection>('connecting')
  private stamped = 0
  private partitions = new Map<string, Partition>()
  readonly connection = this.state.live
  /** Whether what is held whole is here. */
  readonly status: Live<Status>
  /** What is done for this actor is done one thing at a time, in the order it came. */
  private last: Promise<unknown> = Promise.resolve()

  private get wire() {
    return (this.written ??= encoder(this.mofu.options.definitions.find((d) => d.manifest.actor === this.kind)!.manifest))
  }

  /** @internal */
  constructor(mofu: Mofu, name: string) {
    this.mofu = mofu
    this.name = name
    this.id = refOf(name).id
    this.status = statusOf(
      mofu.watch(false, () => mofu.device.whole(name)),
      this,
    )
    const at = `${addressOf(mofu.options.server).replace(/^ws/, 'http')}/${refOf(name).kind}/${encodeURIComponent(this.id)}/attachments`
    this.attachments = new Attachments({
      name,
      device: mofu.device,
      files: mofu.options.attachments,
      url: (id) => `${at}/${id}`,
      request: async (url, init = {}) => {
        // Who is asking is said as the socket says it: the token the app gives, or the cookies a browser has for the server.
        const said = await mofu.options.token?.()
        if (said === null) throw new TypeError('nobody is signed in')
        const headers = {
          ...(init.headers as Record<string, string>),
          ...(said !== undefined && { authorization: `Bearer ${said}` }),
        }
        return (mofu.internals.fetch ?? fetch)(url, {
          ...init,
          headers,
          redirect: 'error',
          credentials: said === undefined ? 'include' : 'omit',
        })
      },
      welcomed: () => this.session?.welcome !== undefined,
      say: (m) => (this.ws ? this.say(this.ws, m) : this.announcements.push(m)),
      changed: () => mofu.tabs.say({ files: [name] } satisfies Heard),
      until: (find, signal) => mofu.until(find, signal),
      watch: (first, find) => mofu.watch(first, find),
      report,
      now: mofu.timing.now,
    })
    // Connected anew, a device asks again for what it waits for.
    this.state.hear(() => (this.state.value === 'syncing' || this.state.value === 'synced') && this.attachments.heard())
  }

  // Given to others on their own, these need no `this`.
  /** Keeps it connected, from now until the function it gives is called. Nothing to wait for. */
  readonly hold = (): (() => void) => this.mofu.hold([JSON.stringify([this.name])])
  /** Tries again after a refusal or after resolving a local conflict. */
  readonly retry = (): void => {
    // What is asked for from here on does not fail for what was so before.
    if (stops.has(this.state.value)) this.state.set('connecting')
    this.mofu.tabs.say({ retry: this.name })
  }
  /** Its rows are removed from this device; nothing is deleted on the server. */
  async removeFromDevice({ discardChanges = false } = {}): Promise<void> {
    await this.turn(async () => {
      const files = await this.mofu.device.filesOf(this.name)
      if (!discardChanges && (await this.mofu.device.filesToSend(this.name)).length > 0) {
        const writes = (await this.mofu.device.pending()).has(this.name)
        throw Object.assign(new PendingChangesError(`"${this.name}" has files the server is not known to have`), {
          writes,
          uploads: true,
        })
      }
      if (!(await this.mofu.device.letGo(this.name, discardChanges)))
        throw new PendingChangesError(`"${this.name}" has not answered every change made here`)
      // Its files are gone with its rows.
      for (const id of files) await this.mofu.options.attachments?.remove(id)
    })
    this.mofu.tabs.say({ removed: this.name })
    this.mofu.look()
  }
  /** One transaction of the app's whose writes to this actor are applied all or none. */
  atomic<T>(body: (tx: unknown) => Promise<T>): Promise<T> {
    return this.mofu.device.atomic(this.name, body)
  }
  // A held ticket survives a change of the tab that owns the network.
  // Coalesce requests that are already waiting when the next POST starts.
  private requested: string[] = []
  private readonly completed = new Set<string>()
  private readonly waitingForRefresh = new Map<string, boolean>()
  /** @internal */
  requests(tickets: string[]) {
    for (const id of this.completed) if (!tickets.includes(id)) this.completed.delete(id)
    this.requested = tickets.filter((id) => !this.completed.has(id))
  }
  /** @internal */
  refreshed(tickets: string[]) {
    for (const id of tickets) if (this.waitingForRefresh.has(id)) this.waitingForRefresh.set(id, true)
    this.mofu.look()
  }
  private answer(tickets: string[]) {
    if (!tickets.length) return
    for (const id of tickets) this.completed.add(id)
    this.requested = this.requested.filter((id) => !this.completed.has(id))
    this.mofu.tabs.say({ refreshed: [this.name, tickets] } satisfies Heard)
  }
  /** Pull a fresh difference, then wait for writes pending at entry. */
  async sync({ signal }: Waiting = {}): Promise<void> {
    const lifetime = this.mofu.lifetime.signal
    lifetime.throwIfAborted()
    signal?.throwIfAborted()
    const ticket = crypto.randomUUID()
    const last = (await this.mofu.device.pending()).get(this.name)?.last
    lifetime.throwIfAborted()
    signal?.throwIfAborted()
    this.waitingForRefresh.set(ticket, false)
    const release = this.mofu.hold([JSON.stringify([this.name, null, null, ticket])])
    try {
      if (stops.has(this.state.value) || this.state.value === 'offline' || this.state.value === 'incompatible') this.retry()
      await this.wait(async (pending) => {
        if (!this.waitingForRefresh.get(ticket)) return
        const left = pending.get(this.name)
        return last === undefined || !left || left.first > last || undefined
      }, signal)
    } finally {
      this.waitingForRefresh.delete(ticket)
      release()
    }
  }
  /** Waits until the actor has answered everything written on this device up to the call. Answered is not accepted. */
  async waitForPendingWrites({ signal }: Waiting = {}): Promise<void> {
    this.mofu.lifetime.signal.throwIfAborted()
    signal?.throwIfAborted()
    const { device } = this.mofu
    const last = (await device.pending()).get(this.name)?.last
    await this.wait(async (pending) => {
      const left = pending.get(this.name)
      return last === undefined || !left || left.first > last || undefined
    }, signal)
  }
  /** One partition of a table, or the whole of one that is held by the page and not partitioned. */
  partition(of: object, at?: unknown): Partition {
    const table = this.mofu.tables.name(of)
    const { partitionBy, paged } = this.mofu.device.table(this.kind, table)
    if (!partitionBy && !paged) throw new Error(`"${table}" is held whole`)
    if (!partitionBy !== (at === undefined || at === null))
      throw new Error(partitionBy ? `"${table}" is partitioned: say which partition` : `"${table}" is not partitioned`)
    const value = partitionBy ? this.mofu.tables.value(table, partitionBy, at) : null
    const name = JSON.stringify([this.name, table, value])
    let p = this.partitions.get(name)
    if (!p) this.partitions.set(name, (p = new Partition(this, this.mofu, { actor: this.name, table, partition: value })))
    return p
  }
  /** Rows by their keys, brought in over the socket and held from then on. One that is not there is passed over. */
  async loadRows(of: object, rows: object[], { signal }: Waiting = {}): Promise<void> {
    signal?.throwIfAborted()
    const { device, tables } = this.mofu
    const table = tables.name(of)
    const { key } = device.table(this.kind, table)
    const keys = rows.map((row) => key.map((c) => tables.valueIn(table, c, row)))
    const release = this.hold()
    try {
      await device.fetch(this.name, table, keys)
      await this.wait(async () => (await device.fetched(this.name, table, keys)) || undefined, signal)
    } finally {
      release()
    }
  }

  private get kind() {
    return refOf(this.name).kind
  }

  // ---- what is relayed and not stored ----

  /** What this tab says of itself, and who the others are. */
  private mine: { value: unknown; at: number; timer?: ReturnType<typeof setTimeout> } = { value: null, at: 0 }
  private known = new Map<string, Other>()
  private others = new Watched<Other[]>([])
  private hearing = new Set<(event: unknown, from: string | null) => void>()
  private readonly present = {
    set: (value: unknown) => {
      fitsRelay(value)
      const { mine } = this
      mine.value = value ?? null
      if (mine.timer) return
      const say = () => ((mine.at = Date.now()), (mine.timer = undefined), this.mofu.speak(this.name, { presence: mine.value }))
      const wait = mine.at + EVERY - Date.now()
      if (wait <= 0) say()
      else mine.timer = setTimeout(say, wait)
    },
    others: this.others.live,
  }
  presence() {
    return this.present
  }
  private readonly moments = {
    send: (event: unknown) => (fitsRelay(event), this.mofu.speak(this.name, { event })),
    subscribe: (listener: (event: any, from: string | null) => void) => {
      const own = (event: unknown, from: string | null) => listener(event, from)
      this.hearing.add(own)
      return () => void this.hearing.delete(own)
    },
  }
  broadcast() {
    return this.moments
  }
  /** @internal Another tab has begun to connect, and does not know what this one said. */
  sayAgain() {
    if (this.mine.value !== null) this.mofu.speak(this.name, { presence: this.mine.value })
  }
  /** @internal */
  told(who?: string, what?: Other | null) {
    if (!who) this.known.clear()
    else if (what) this.known.set(who, what)
    else this.known.delete(who)
    this.others.set([...this.known.values()])
  }
  /** @internal */
  happened(event: unknown, from: string | null) {
    for (const l of [...this.hearing]) l(event, from)
  }

  /** Of the tab that connects: what each tab says of itself, and the number it speaks by. */
  private speakers = new Map<string, { number: number; presence: unknown }>()
  private speaking = 0
  /** @internal */
  speak(tab: string, what: Spoken) {
    if ('event' in what) return this.utter({ type: 'say', event: what.event })
    const speaker = this.speakers.get(tab) ?? { number: this.speaking++, presence: null }
    speaker.presence = what.presence
    this.speakers.set(tab, speaker)
    this.utter({ type: 'say', speaker: speaker.number, presence: speaker.presence })
  }
  /** @internal Those that are no more are not present. */
  silence(gone: (tab: string) => boolean) {
    for (const tab of [...this.speakers.keys()].filter(gone)) (this.speak(tab, { presence: null }), this.speakers.delete(tab))
  }
  /** @internal A tab that has just opened is told who is there. */
  tellOthers() {
    for (const [who, what] of this.known) this.mofu.tabs.say({ said: [this.name, who, what] } satisfies Heard)
  }
  /** What is not said while the actor hears is not said later. */
  private utter(m: Say) {
    if (this.ws && this.session?.welcome) this.say(this.ws, m)
  }

  /** The files of its rows: made here and sent beside them, and others' read from the server. */
  readonly attachments: Attachments

  private turn<T>(body: () => Promise<T>): Promise<T> {
    const made = this.last.then(body)
    this.last = made.catch(() => {})
    return made
  }

  /** @internal */
  heard(c: Connection) {
    if (this.state.value === c) return
    this.state.set(c)
    this.mofu.look()
  }
  /** @internal */
  again() {
    if (!this.mofu.options.realtime) this.drop('connecting')
    this.stopped = false
    this.set('connecting')
    this.mofu.look()
  }
  /** @internal Removed by any tab: it does not come back by itself while the same screens hold it. */
  removed() {
    this.stopped = true
    this.drop('removed')
  }
  /** @internal Waits for what only the actor can bring. What is here already needs no actor; nor is it waited for where it was said that it will not come. */
  wait<T>(find: (pending: Pending) => Promise<T | undefined>, signal?: AbortSignal): Promise<T> {
    return this.mofu.until(async (pending) => {
      const found = await find(pending)
      const c = this.state.value
      if (found === undefined && stops.has(c)) throw new UnavailableError(c as Stopped)
      return found
    }, signal)
  }
  private set(c: Connection) {
    if (this.state.value === c) return
    this.state.set(c)
    // Only the one that connects knows: another that is closed says nothing of it.
    if (this.mofu.sends) this.mofu.tabs.say({ connection: [[this.name, c]] })
    this.mofu.look()
  }
  /** @internal Whether somebody holds it, or something waits to be sent. A while passes before it is let go, for a screen is followed by another. */
  want(wanted: boolean) {
    if (wanted) {
      clearTimeout(this.linger)
      this.linger = undefined
      this.wanted = true
      if (!this.timer && !this.session) this.begin()
    } else if (this.wanted && !this.linger) {
      const end = () => {
        this.linger = undefined
        this.wanted = this.stopped = false
        this.tries = 0
        this.drop('connecting')
      }
      // Stopped, there is no connection to keep for the next screen, which tries anew.
      if (this.stopped) end()
      else this.linger = setTimeout(end, this.mofu.timing.linger)
    }
  }
  /** @internal Connects now, where it is to be connected and is not. */
  begin() {
    if (!this.wanted || this.stopped || !this.mofu.sends || this.ws || this.http || this.opening) return
    clearTimeout(this.timer)
    this.timer = undefined
    if (!this.mofu.options.realtime) {
      // Another tab, a new hold or an explicit retry can wake the actor
      // before the server's deadline. Keep the same deadline in this owner.
      const wait = this.retryAt - this.mofu.timing.now()
      if (wait > 0) {
        this.timer = setTimeout(() => this.begin(), Math.min(wait, 2_147_483_647))
        return
      }
      this.retryAt = 0
      const interval = this.mofu.options.pollInterval ?? 30_000
      if (!this.beat && interval !== false) {
        this.beat = setInterval(() => this.visit(), interval)
        ;(this.beat as { unref?(): void }).unref?.()
      }
      return this.visit()
    }
    this.opening = true
    // A network that swallows everything says no more than none does.
    const silent = setTimeout(() => this.state.value === 'connecting' && this.set('offline'), 10_000)
    ;(silent as { unref?(): void }).unref?.()
    this.turn(async () => {
      const { session, hello } = await this.mofu.device.open(this.name)
      const url = `${addressOf(this.mofu.options.server)}/${this.kind}/${encodeURIComponent(this.id)}`
      // Asked for before each connection: it may have been renewed, or the person may have signed out.
      const { token } = this.mofu.options
      const said = token && (await token())
      if (!this.wanted || this.stopped || !this.mofu.sends) {
        this.opening = false
        return
      }
      if (said === null) {
        this.opening = false
        // Nobody is signed in, and the server would say no more: as with its word, it is the app that tries again.
        this.stopped = true
        this.tries = 0
        return this.drop('unauthenticated')
      }
      // A socket of a browser's carries no header of the page's: the token is said where the socket names its protocols.
      const protocols =
        said === undefined
          ? undefined
          : [
              'mofu',
              `mofu.token.${(new TextEncoder().encode(said) as unknown as { toBase64(options: { alphabet: 'base64url'; omitPadding: true }): string }).toBase64({ alphabet: 'base64url', omitPadding: true })}`,
            ]
      const ws = await (this.mofu.internals.socket?.(url, protocols) ?? new WebSocket(url, protocols))
      this.opening = false
      // It was disconnected meanwhile.
      if (!this.wanted || this.stopped || !this.mofu.sends) return ws.close()
      this.ws = ws
      this.session = session
      // Every message is bytes, each way.
      ws.binaryType = 'arraybuffer'
      const greet = () => this.ws === ws && ws.send(this.wire.fromDevice(hello))
      if (ws.readyState === ws.OPEN) greet()
      else ws.addEventListener('open', greet)
      ws.addEventListener('message', (e) => {
        if (this.ws !== ws) return
        this.unheard = 0
        // A frame of text is the answer to `ping`, and says no more than that the connection is there.
        if (typeof e.data !== 'string') void this.turn(() => this.read(ws, e.data as ArrayBuffer)).catch((e) => this.failed(ws, e))
      })
      ws.addEventListener('close', () => this.ws === ws && this.lost('offline'))
      // A connection that has gone without a word is not told of by a browser for minutes. Nothing heard in two beats, and it is lost.
      this.unheard = 0
      this.beat = setInterval(() => {
        if (this.unheard++ === 2) return this.lost('offline')
        if (ws.readyState === ws.OPEN) ws.send('ping')
      }, this.mofu.timing.beat)
      ;(this.beat as { unref?(): void }).unref?.()
    }).catch((e) => {
      this.opening = false
      report(e)
      this.lost('offline')
    })
  }

  // Only one visit can be in flight. Each starts at the last committed
  // cursor and re-reads credentials. A retry reconstructs the command from
  // SQLite, including the number of a batch that lost its acknowledgement.
  private http?: AbortController
  private refreshing = false
  private announcements: Attach[] = []
  private visit(command?: Push | Ask | Attach) {
    if (!this.wanted || this.stopped || !this.mofu.sends || this.http) return
    const tickets = this.requested
    const flight = (this.http = new AbortController())
    const { device, options, internals } = this.mofu
    const post = async () => {
      const { session, hello } = await this.turn(() => device.open(this.name))
      if (command?.type === 'ask') session.asked.set(command.request, command)
      const token = await options.token?.()
      if (this.http !== flight) return
      const stop = (reason: 'unauthenticated' | 'noAccess') => {
        this.stopped = true
        this.drop(reason)
      }
      if (token === null) return stop('unauthenticated')
      const url = addressOf(options.server).replace(/^ws/, 'http') + '/' + this.kind + '/' + encodeURIComponent(this.id)
      const parts = [frame(this.wire.fromDevice(hello))]
      if (command) parts.push(frame(this.wire.fromDevice(command)))
      const response = await (internals.fetch ?? fetch)(url, {
        method: 'POST',
        body: new Blob(parts),
        redirect: 'error',
        headers: { 'content-type': exchangeType, ...(token !== undefined && { authorization: 'Bearer ' + token }) },
        credentials: token === undefined ? 'include' : 'omit',
        signal: AbortSignal.any([flight.signal, AbortSignal.timeout(120_000)]),
      })
      if (this.http !== flight) return
      if (response.status === 401) return stop('unauthenticated')
      if (response.status === 403) return stop('noAccess')
      if (!response.ok || !response.body || response.headers.get('content-type')?.split(';')[0] !== exchangeType) {
        const now = this.mofu.timing.now()
        this.retryAt = now + retryDelay(response.headers.get('retry-after'), now)
        throw new Error('Mofu HTTP sync failed (' + response.status + ')')
      }
      this.session = session
      let attached = false
      for await (const data of frames(response.body)) {
        if (this.http !== flight) return
        const m = fromActor(data)
        if (m.type === 'attached') attached = true
        await this.turn(async () => {
          if (this.http === flight) await this.accept(m, session)
        })
      }
      if (this.http !== flight) return
      if (!session.welcome || session.inParts || !session.caughtUp) throw new Error('incomplete Mofu exchange')
      // A full refresh or a multi-part response can defer the command.
      // Page requests are derived from current ranges on the next look.
      session.asked.clear()
      this.answer(tickets)
      if (command?.type === 'attach' && !attached) this.announcements.unshift(command)
      this.http = undefined
      this.refreshing = false
      // A successful hello may still be followed by the same failing push.
      // Reset backoff after a completed command or a fully drained actor.
      if (command) this.tries = 0
      this.mofu.look()
    }
    void post().catch(async (e) => {
      if (this.http !== flight) return
      if (e instanceof ClientUnconfirmed) return this.mofu.anew().catch(report)
      if (e instanceof OutOfStep) await device.giveUpCursor(this.name).catch(report)
      if (this.http === flight) this.lost('offline')
    })
  }

  private httpLook(pending: boolean, held: Part[], now: number) {
    const session = this.session
    if (!this.wanted || !session?.caughtUp || this.http || this.refreshing) return
    this.refreshing = true
    this.turn(async () => {
      if (this.session !== session) return
      const ready = await this.attachments.ready()
      const command =
        this.announcements.shift() ??
        (ready && pending ? await this.mofu.device.push(session) : undefined) ??
        (await this.mofu.device.asks(session, held))[0]
      if (this.session !== session || this.http) return
      this.refreshing = false
      if (command) {
        this.set('syncing')
        this.visit(command)
      } else if (this.requested.length) this.visit()
      else if (ready) {
        this.tries = 0
        if (this.state.value !== 'synced') {
          this.set('synced')
          await this.mofu.device.sweep(this.name, now - (this.mofu.options.keepDays ?? 7) * 86_400_000)
        }
      }
    }).catch((e) => {
      if (this.session === session) {
        report(e)
        this.lost('offline')
      }
    })
  }

  private async read(ws: WebSocket, data: ArrayBuffer) {
    if (this.ws !== ws) return
    await this.accept(fromActor(new Uint8Array(data)), this.session!, ws)
  }
  private async accept(m: ReturnType<typeof fromActor>, session: Session, ws?: WebSocket) {
    try {
      return await this.applyMessage(m, session, ws)
    } catch (error) {
      // A failed SQLite constraint (including extended codes) rolls back
      // the apply transaction. Polling harder cannot repair the same row.
      // Only send the category to other tabs, never row values or SQL.
      const { errcode, code } = (error ?? {}) as { errcode?: number; code?: string }
      const constraint = (typeof errcode === 'number' && (errcode & 255) === 19) ||
        (typeof code === 'string' && /^SQLITE_CONSTRAINT(?:_|$)/.test(code))
      if (!constraint || session !== this.session) throw error
      this.stopped = true
      this.tries = 0
      this.drop('localConflict')
    }
  }
  private async applyMessage(m: ReturnType<typeof fromActor>, session: Session, ws?: WebSocket) {
    const { device } = this.mofu
    if (m.type === 'attached') return this.attachments.attached(m)
    if (m.type === 'stored') {
      await this.attachments.stored(m.id)
      return this.mofu.tabs.say({ files: [this.name, m.id] } satisfies Heard)
    }
    if (m.type === 'incompatible') return this.lost('incompatible')
    if (m.type === 'refused') {
      // Said, and not guessed. What is here stays until the app says otherwise, and it is the app that tries again.
      this.stopped = true
      this.tries = 0
      return this.drop(
        ({ refused: 'noAccess', ended: 'deleted' } as Record<string, Connection>)[m.reason] ?? (m.reason as Connection),
      )
    }
    if (m.type === 'welcome') {
      if (ws || this.state.value !== 'synced') this.set('syncing')
      await device.welcome(session, m)
      for (const { number, presence } of this.speakers.values())
        if (presence !== null) this.utter({ type: 'say', speaker: number, presence })
      return
    }
    if (m.type === 'said') {
      const { tabs } = this.mofu
      if ('event' in m) tabs.say({ event: [this.name, m.event, m.identity] } satisfies Heard)
      else
        tabs.say({
          said: [
            this.name,
            `${m.connection}:${m.speaker}`,
            m.presence === null ? null : { identity: m.identity, value: m.presence },
          ],
        } satisfies Heard)
      return
    }
    if (m.type === 'page') {
      await device.page(session, m)
      return this.mofu.look()
    }
    if (!(await device.receive(session, m))) return ws && this.say(ws, { type: 'next' })
    if (ws && session.caughtUp) this.tries = 0
    this.mofu.look()
  }
  private say(ws: WebSocket, m: Push | Next | Ask | Say | Attach) {
    if (this.ws === ws && ws.readyState === ws.OPEN) ws.send(this.wire.fromDevice(m))
  }

  /** @internal What was written is sent, and what is wanted is asked for. */
  look(pending: boolean, held: Part[]) {
    const { ws, session } = this
    // What is held is kept, from its last day on, and not from its first.
    const now = this.mofu.timing.now()
    if (held.length > 0 && Math.abs(now - this.stamped) > 3_600_000)
      ((this.stamped = now), void this.mofu.device.touch(held, now).catch(report))
    if (!this.mofu.options.realtime) return this.httpLook(pending, held, now)
    if (!ws || !session?.caughtUp) return
    this.turn(async () => {
      if (this.ws !== ws) return
      for (const ask of await this.mofu.device.asks(session, held)) this.say(ws, ask)
      if (this.ws !== ws) return
      const synced = !pending && !session.inParts && session.asked.size === 0
      this.set(synced ? 'synced' : 'syncing')
      if (synced) this.answer(this.requested)
      if (synced) await this.mofu.device.sweep(this.name, now - (this.mofu.options.keepDays ?? 7) * 86_400_000)
      // A batch waits for the actor's word on every attachment made here: one message each way, and not the upload.
      const push = (await this.attachments.ready()) && pending && this.ws === ws && (await this.mofu.device.push(session))
      if (push) this.say(ws, push)
    }).catch((e) => this.failed(ws, e))
  }

  private async failed(ws: WebSocket, e: unknown) {
    if (this.ws !== ws) return
    if (e instanceof ClientUnconfirmed) return this.mofu.anew().catch(report)
    if (!(e instanceof OutOfStep)) report(e)
    // What it has does not fit what it is sent: it takes the actor whole.
    if (e instanceof OutOfStep) await this.mofu.device.giveUpCursor(this.name).catch(report)
    if (this.ws === ws) this.lost('offline')
  }
  /** The connection ended, and not by the app's wish. It is tried again, less and less often. */
  private lost(status: 'offline' | 'incompatible') {
    this.drop(status)
    if (!this.wanted || this.stopped) return
    const most = status === 'incompatible' ? 300_000 : 30_000
    this.timer = setTimeout(() => this.begin(), Math.random() * Math.min(most, 500 * 2 ** this.tries++))
  }
  /** @internal */
  dispose() {
    clearTimeout(this.mine.timer)
    this.mine = { value: null, at: 0 }
    clearTimeout(this.linger)
    this.linger = undefined
    this.wanted = false
    this.drop()
  }
  /** @internal */
  drop(status: Connection = 'offline') {
    clearTimeout(this.timer)
    clearInterval(this.beat)
    this.timer = this.beat = undefined
    const { ws } = this
    this.http?.abort()
    this.http = undefined
    this.announcements = []
    this.refreshing = false
    this.ws = this.session = undefined
    this.attachments.lost()
    ws?.close()
    // Who was there is not known to be there now.
    if (ws) this.mofu.tabs.say({ said: [this.name] } satisfies Heard)
    this.set(status)
  }
}

/** Of something that is here or is not, and is brought by an actor. */
function statusOf(here: Live<boolean>, { connection }: { connection: Live<Connection> }): Live<Status> {
  const now = (): Status =>
    here.current ? 'ready' : ['connecting', 'syncing', 'synced'].includes(connection.current) ? 'loading' : 'unavailable'
  return {
    get current() {
      return now()
    },
    subscribe: (changed) => {
      let was = now()
      const look = () => now() !== was && ((was = now()), changed())
      const stops = [here.subscribe(look), connection.subscribe(look)]
      return () => stops.forEach((stop) => stop())
    },
  }
}
/** Where a socket is opened, of the address the app gives: one of the web's, or a path of the page's own site. */
const addressOf = (server: string) => server.replace(/^http/, 'ws')

/** One partition of a table, in one sync actor: a channel's messages. This alone connects to nothing and stores nothing. */
export class Partition {
  readonly ranges: Live<HeldRange[]>
  /** Whether its newest is here. */
  readonly status: Live<Status>
  private actor: Actor
  private mofu: Mofu
  private part: Part
  /** @internal */
  constructor(actor: Actor, mofu: Mofu, part: Part) {
    this.actor = actor
    this.mofu = mofu
    this.part = part
    const { device } = mofu
    this.ranges = mofu.watch<HeldRange[]>([], async () => (await device.ranges(part)).map(range))
    this.status = statusOf(
      mofu.watch(false, () => device.here(part)),
      actor,
    )
  }
  /** Keeps it here and up to date, and its actor connected, from now until the function it gives is called. Nothing to wait for. */
  readonly hold = (): (() => void) => {
    const { actor, table, partition } = this.part
    const release = this.mofu.hold([JSON.stringify([actor, table, partition])])
    const touch = () => {
      if (!this.mofu.lifetime.signal.aborted) void this.mofu.device.touch([this.part], this.mofu.timing.now()).catch(report)
    }
    touch()
    return () => (release(), touch())
  }
  // Each ends once the rows are in the app's table, and holds the partition until then. With no network it waits; `signal` ends the
  // wait, and what does not come by waiting is an `UnavailableError`. They need no `this`: an adapter gives them on as they are.
  readonly loadNewest = (options?: Waiting): Promise<void> => this.load(async () => [], options)
  /** The page before a range, and with none before the newest that is here. */
  readonly loadOlder = ({ range, signal }: Waiting & { range?: HeldRange } = {}): Promise<void> =>
    this.load(async () => (range ? [{ before: range.after }] : this.mofu.device.before(this.part)), { signal })
  readonly loadNewer = (range: HeldRange, options?: Waiting): Promise<void> =>
    this.load(async () => (range.through === null ? [] : [{ after: range.through }]), options)
  readonly loadAround = (arrival: number, options?: Waiting): Promise<void> =>
    this.load(async () => [{ before: arrival }, { after: arrival }], options)
  private async load(from: () => Promise<Place[]>, { signal }: Waiting = {}): Promise<void> {
    signal?.throwIfAborted()
    const release = this.hold()
    try {
      const places = await from()
      await this.actor.wait(
        async () => (await this.mofu.device.read(this.part, places, this.mofu.timing.now())) || undefined,
        signal,
      )
    } finally {
      release()
    }
  }
}
