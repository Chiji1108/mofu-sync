// What an app is given: its sync actors, connected for as long as it wants them so. The rules are the device's
// (device.ts); here are its sockets, and who is told what.

import { adds, type Definition, type Manifest } from '@mofu-sync/definition'
import type { Ask, Changes, Incompatible, Next, Page, Push, Refused, Value, Welcome } from '@mofu-sync/server'
import { ClientUnconfirmed, Device, type OperationOutcome, type Part, type Session, type Transactions } from './device.ts'
import { OutOfStep, type Place, type Ranges } from './rows.ts'

/** What is needed of the SQLite the app runs on. A package for one gives this. */
export type Database = Transactions & {
  /** Called after a commit that may have written to the outbox or to what the device says it holds (`mofu_partitions`, `mofu_asked`, `mofu_outcomes`), on this connection or another, and after the app's own queries were told of it: what is said of rows is said no sooner than they are shown. */
  committed(listener: () => void): () => void
  /** Runs it for one at a time of those that have the database open. It ends when the promise it gives does. */
  alone(run: () => Promise<void>): Promise<void>
  /** What those that have the database open say to one another. One that has it to itself needs none. */
  tabs?: Tabs
}
/**
 * What is held is known of the tabs that are open, and is never written down: one that is closed, or is killed, holds nothing from
 * then on, and nobody has to find that out and put it right.
 */
export type Tabs = {
  /** Holds a name until the function it gives is called, or this tab is no more. */
  hold(name: string): () => void
  /** The names held by any tab, this one too. */
  held(): Promise<Set<string>>
  /** Says something to every tab, this one too. */
  say(what: object): void
  listen(listener: (what: any) => void): () => void
}
/** For one that has its database to itself: a phone, or a test. */
export function alone(): Tabs {
  const names = new Map<object, string>()
  const listeners = new Set<(what: any) => void>()
  return {
    hold: (name) => { const own = {}; names.set(own, name); return () => void names.delete(own) },
    held: async () => new Set(names.values()),
    say: (what) => void queueMicrotask(() => { for (const l of [...listeners]) l(what) }),
    listen: (l) => (listeners.add(l), () => void listeners.delete(l)),
  }
}

export type Options = {
  database: Database
  /**
   * Whose the database is: who is signed in, by the same text as the server knows them by. The first it is opened for has it from then on,
   * and for another it does not open. Until someone is signed in there is nobody to sync for, and `mofu` is not called.
   */
  account: string
  /** The definition as it was generated, and the column of the device's tables that names the sync actor a row belongs to. */
  tables: { definition: Definition; actor: string }
  /** Where the app's Worker is. A sync actor's name is added to it. */
  server: string
  /** How a socket is opened, where it needs more than a URL: a browser sends the cookies it has for the server by itself. */
  socket?(url: string): WebSocket | Promise<WebSocket>
  /** How long a partition nobody holds is kept. */
  keepDays?: number
  /** @internal */ timing?: Partial<Timing>
}
/** How long a connection is kept after the last who held it, how often it is looked what is still held, and the clock. */
type Timing = { linger: number; look: number; now(): number }

/** Of what is held: `ready`, it is here, and empty means empty; `loading`, it is coming; `unavailable`, it is not here and cannot come now: `connection` says why. */
export type Status = 'loading' | 'ready' | 'unavailable'
export type Connection =
  | 'connecting' // not tried yet, or being tried for the first time since it was held
  | 'offline' // it was tried in vain; changes are kept and sent later
  | 'syncing' // connected, with changes still to send or to receive
  | 'synced' // nothing to send, and everything received
  | 'incompatible' // the server does not take this app's sync contract. Changes are kept, and Mofu tries again
  | 'unauthenticated' // nobody is signed in at the server, or another than the database's account. Changes are kept, and nothing is tried until `retry` is called
  | 'noAccess' // the person may not connect to this sync actor. The same holds
  | 'deleted' // the sync actor is no more. The same holds
  | 'removed' // the app removed it from this device, in this tab or another. It is taken up again at `retry`, or when it is held after every screen had let go of it: one that follows another at once is none
  | 'clientUnconfirmed' // the database was set back, or is not the only one with its client id, until `startAsNewClient()`

/**
 * Rows of a partition that this device holds with none missing between them: those whose arrival is greater than `after`, and no
 * greater than `through`. With `after` 0 there is nothing older. With `through` null it reaches the newest, and new rows join it.
 */
export type HeldRange = { after: number; through: number | null }

/** Where Mofu no longer tries by itself: somebody has to do something first. */
export type Stopped = 'unauthenticated' | 'noAccess' | 'deleted' | 'removed'
const stops = new Set<string>(['unauthenticated', 'noAccess', 'deleted', 'removed'])
/** What was waited for does not come by waiting. Nothing on the device was changed by it. */
export class UnavailableError extends Error {
  readonly reason: Stopped
  constructor(reason: Stopped) {
    super(`it cannot come: ${reason}`)
    this.reason = reason
  }
}

/** Letting go of a sync actor would lose what only this device has. Nothing was changed. */
export class PendingChangesError extends Error {
  /** A change the actor has not answered, sent or not. */
  readonly writes = true
  /** A file the server is not known to have. This client has no files yet. */
  readonly uploads = false
}

/** Listeners told now, where there is something to tell, and on each change. */
export type Live<T> = { readonly current: T; subscribe(changed: () => void): () => void }
class Watched<T> {
  value?: T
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
  listen = (listener: (value: T) => void): (() => void) => {
    // Each listening is its own, though the function be the same.
    const own = (value: T) => listener(value)
    this.listeners.add(own)
    if (this.value !== undefined) own(this.value)
    return () => void this.listeners.delete(own)
  }
}

export async function mofu(options: Options): Promise<Mofu> {
  const { definition, actor } = options.tables
  if (definition.format !== 1) throw new Error('the definition is of a form this client was not built for')
  const device = new Device(options.database, {
    account: options.account,
    now: options.timing?.now,
    tables: definition.manifest.tables.map((t) => ({ ...t, actor })),
    contract: definition.digest,
    manifest: JSON.stringify(definition.manifest),
  })
  await device.start(crypto.randomUUID(), (was) => adds(JSON.parse(was) as Manifest, definition.manifest))
  return new Mofu(device, options)
}

export class Mofu {
  /** @internal */ readonly device: Device
  /** @internal */ readonly options: Options
  /** @internal This one, of those that have the database open, sends and receives. */ sends = false
  /** @internal */ unconfirmed = false
  private actors = new Map<string, Actor>()
  private waiting = new Set<() => Promise<void>>()
  /** What is told of rows, looked at when the app's queries are. */
  private showing = new Set<() => Promise<void>>()
  private shown = false
  private names = new Watched<string[]>()
  private listeners = new Set<(outcome: OperationOutcome) => unknown>()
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
  constructor(device: Device, options: Options) {
    this.device = device
    this.options = options
    this.stop.push(options.database.committed(() => ((this.shown = true), this.look())))
    this.tabs = options.database.tabs ?? alone()
    this.timing = { linger: 5000, look: 15_000, now: Date.now, ...options.timing }
    this.stop.push(this.tabs.listen((m) => this.hear(m)))
    // Of a tab that was killed nobody is told.
    const every = setInterval(() => this.look(), this.timing.look)
    ;(every as { unref?(): void }).unref?.()
    this.stop.push(() => clearInterval(every))
    this.tabs.say({ who: true })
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
      this.look()
      void this.tell()
      await closed
    })
    this.look()
  }

  /** A sync actor, by its name. This alone connects to nothing and stores nothing. */
  actor(name: string): Actor {
    let actor = this.actors.get(name)
    if (!actor) this.actors.set(name, (actor = new Actor(this, name)))
    return actor
  }

  /**
   * The outcomes of operations that were not applied, one at a time. Each is kept in the database until the listener has returned,
   * or the promise it gave has ended: closed before, the app is told again. Of several tabs, the one that sends is told.
   */
  outcomes(listener: (outcome: OperationOutcome) => unknown): () => void {
    const own = (o: OperationOutcome) => listener(o)
    this.listeners.add(own)
    this.failed.clear()
    void this.tell()
    return () => void this.listeners.delete(own)
  }

  /** The sync actors with a change of the app's they have not answered: those not connected too. */
  pending(listener: (actors: string[]) => void): () => void {
    return this.names.listen(listener)
  }

  /** Goes on as a new client, where the status is `clientUnconfirmed`. */
  async startAsNewClient(): Promise<void> {
    if (!this.unconfirmed) return
    await this.device.startAsNewClient(crypto.randomUUID())
    this.unconfirmed = false
    for (const a of this.actors.values()) a.drop()
    this.reconnect()
    this.look()
  }

  /** Disconnects from everything, and lets another tab send and receive. The database stays open. */
  close() {
    this.closed = true
    this.sends = false
    for (const a of this.actors.values()) a.drop()
    for (const stop of this.stop.splice(0)) stop()
  }

  /** Tells what has not been told, for as long as there is any. */
  private async tell() {
    this.tellAgain = true
    if (this.telling) return
    this.telling = true
    try {
      while (this.tellAgain) {
        this.tellAgain = false
        const next = (await this.device.outcomes()).find((o) => !this.failed.has(o.id))
        // Looked at after the read, for those who listened may have left meanwhile: told to nobody, it would be lost.
        if (!next || !this.sends || this.listeners.size === 0) continue
        this.tellAgain = true
        try {
          await Promise.all([...this.listeners].map(async (l) => l(next)))
          await this.device.dealtWith(next.id)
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
  /** @internal The database was found to be another's, or an earlier one. Nothing is sent or received. */
  stopAll() {
    this.unconfirmed = true
    for (const a of this.actors.values()) a.drop()
  }
  private reconnect() {
    for (const a of this.actors.values()) a.begin()
  }

  private closed = false
  /** Another tab says how it is connected, or asks, or something is held or let go there. */
  private hear(m: { who?: true; held?: true; retry?: string; removed?: string; connection?: [string, Connection][] }) {
    for (const [name, c] of (!this.sends && m.connection) || []) this.actor(name).heard(c)
    if (!this.sends) return void (m.held && this.look())
    if (m.who) this.tabs.say({ connection: [...this.actors].map(([name, a]) => [name, a.connection.current]) })
    if (m.retry) this.actor(m.retry).again()
    if (m.removed) this.actor(m.removed).removed()
    if (m.held) this.look()
  }
  /** @internal */
  hold(names: string[]): () => void {
    const held = names.map((n) => this.tabs.hold(n))
    this.tabs.say({ held: true })
    let over = false
    return () => {
      if (over) return
      over = true
      for (const release of held) release()
      this.tabs.say({ held: true })
    }
  }
  /** @internal Something was written, or was answered: it is sent, and who waits for it is told. */
  look() {
    this.again = true
    if (this.looking) return
    this.looking = true
    void (async () => {
      while (this.again) {
        this.again = false
        const pending = await this.device.pending()
        this.names.set([...pending.keys()])
        this.held = await this.tabs.held()
        if (this.closed) return
        // Connected are those that are held, and those with something to send.
        if (this.sends) {
          const names = [...this.held].map((n) => JSON.parse(n) as [string, string?, Value?])
          const parts = names.flatMap(([actor, table, partition]) => (table ? [{ actor, table, partition: partition! }] : []))
          const wanted = new Set([...names.map(([actor]) => actor), ...pending.keys()])
          for (const name of new Set([...wanted, ...this.actors.keys()])) this.actor(name).want(wanted.has(name))
          for (const [name, a] of this.actors) a.look(pending.has(name), parts.filter((p) => p.actor === name))
        }
        for (const w of [...this.waiting]) await w()
        if (this.shown) {
          this.shown = false
          for (const w of [...this.showing]) await w()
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
    const found = new Watched<T>()
    found.value = first
    const look = async () => found.set(await find())
    let n = 0
    return {
      get current() { return found.value! },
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
  until<T>(find: () => Promise<T | undefined>, signal?: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
      const end = () => {
        this.waiting.delete(look)
        signal?.removeEventListener('abort', aborted)
      }
      const aborted = () => (end(), reject(signal!.reason))
      const look = async () => {
        try {
          const found = await find()
          if (found !== undefined) end(), resolve(found)
        } catch (e) {
          end(), reject(e)
        }
      }
      this.waiting.add(look)
      signal?.addEventListener('abort', aborted)
      // It may have happened since it was asked.
      if (signal?.aborted) aborted()
      else this.look()
    })
  }
}

const range = ([after, through]: Ranges[number]): HeldRange => ({ after, through })
const report = (e: unknown) => console.error('mofu:', e)

/** One sync actor, as this device has it. */
export class Actor {
  readonly name: string
  private mofu: Mofu
  private wanted = false
  private ws?: WebSocket
  private session?: Session
  private opening = false
  private tries = 0
  private timer?: ReturnType<typeof setTimeout>
  private linger?: ReturnType<typeof setTimeout>
  /** The server said no, or it was removed from the device: not tried until it is held anew, or the app says so. */
  private stopped = false
  private state = new Watched<Connection>()
  private stamped = 0
  private partitions = new Map<string, Partition>()
  readonly connection: Live<Connection>
  /** What is done for this actor is done one thing at a time, in the order it came. */
  private last: Promise<unknown> = Promise.resolve()

  /** @internal */
  constructor(mofu: Mofu, name: string) {
    this.mofu = mofu
    this.name = name
    this.state.set('connecting')
    const { state } = this
    this.connection = { get current() { return state.value! }, subscribe: state.hear }
  }

  /** Keeps it connected, from now until the function it gives is called. Nothing to wait for. */
  hold(): () => void {
    return this.mofu.hold([JSON.stringify([this.name])])
  }
  /** Tries again, where the server said no. */
  retry(): void {
    // What is asked for from here on does not fail for what was so before.
    if (stops.has(this.state.value!)) this.state.set('connecting')
    this.mofu.tabs.say({ retry: this.name })
  }
  /** Its rows are removed from this device; nothing is deleted on the server. */
  async removeFromDevice({ discardChanges = false } = {}): Promise<void> {
    await this.turn(async () => {
      if (!(await this.mofu.device.letGo(this.name, discardChanges))) throw new PendingChangesError(`"${this.name}" has not answered every change made here`)
    })
    this.mofu.tabs.say({ removed: this.name })
    this.mofu.look()
  }
  /** Waits until the actor has answered everything written on this device up to the call. Answered is not accepted. */
  async waitForPendingWrites({ signal }: { signal?: AbortSignal } = {}): Promise<void> {
    signal?.throwIfAborted()
    const { device } = this.mofu
    const last = (await device.pending()).get(this.name)?.last
    if (last === undefined) return
    await this.wait(async () => {
      const left = (await device.pending()).get(this.name)
      return !left || left.first > last || undefined
    }, signal)
  }
  /** One partition of a table, or the whole of one that is held by the page and not partitioned. */
  partition(table: string, value: string | number | null = null): Partition {
    const { partitionBy, paged } = this.mofu.device.table(table)
    if (!partitionBy && !paged) throw new Error(`"${table}" is held whole`)
    if (!partitionBy !== (value === null)) throw new Error(partitionBy ? `"${table}" is partitioned: say which partition` : `"${table}" is not partitioned`)
    const name = JSON.stringify([this.name, table, value])
    let p = this.partitions.get(name)
    if (!p) this.partitions.set(name, (p = new Partition(this, this.mofu, { actor: this.name, table, partition: value })))
    return p
  }
  /** Rows by their keys, brought in over the socket and held from then on. One that is not there is passed over. */
  async loadRows(table: string, keys: Record<string, Value>[], { signal }: { signal?: AbortSignal } = {}): Promise<void> {
    signal?.throwIfAborted()
    const { device } = this.mofu
    const of = keys.map((k) => device.table(table).key.map((c) => {
      if (k[c] === undefined || k[c] === null) throw new Error(`a key of "${table}" has its "${c}"`)
      return k[c]
    }))
    const release = this.hold()
    try {
      await device.fetch(this.name, table, of)
      await this.wait(async () => (await device.fetched(this.name, table, of)) || undefined, signal)
    } finally {
      release()
    }
  }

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
  wait<T>(find: () => Promise<T | undefined>, signal?: AbortSignal): Promise<T> {
    return this.mofu.until(async () => {
      const found = await find()
      const c = this.state.value!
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
      if (!this.timer) this.begin()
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
    if (!this.wanted || this.stopped || !this.mofu.sends || this.mofu.unconfirmed || this.ws || this.opening) return
    clearTimeout(this.timer)
    this.timer = undefined
    this.opening = true
    // A network that swallows everything says no more than none does.
    const silent = setTimeout(() => this.state.value === 'connecting' && this.set('offline'), 10_000)
    ;(silent as { unref?(): void }).unref?.()
    this.turn(async () => {
      const { session, hello } = await this.mofu.device.open(this.name)
      const url = `${this.mofu.options.server}/${this.name}`
      const ws = await (this.mofu.options.socket?.(url) ?? new WebSocket(url))
      this.opening = false
      // It was disconnected meanwhile.
      if (!this.wanted || this.stopped || !this.mofu.sends || this.mofu.unconfirmed) return ws.close()
      this.ws = ws
      this.session = session
      const greet = () => this.ws === ws && ws.send(JSON.stringify(hello))
      if (ws.readyState === ws.OPEN) greet()
      else ws.addEventListener('open', greet)
      ws.addEventListener('message', (e) => void this.turn(() => this.read(ws, e.data as string)).catch((e) => this.failed(ws, e)))
      ws.addEventListener('close', () => this.ws === ws && this.lost('offline'))
    }).catch((e) => {
      this.opening = false
      report(e)
      this.lost('offline')
    })
  }

  private async read(ws: WebSocket, data: string) {
    if (this.ws !== ws) return
    const { device } = this.mofu
    const session = this.session!
    const m = JSON.parse(data) as Welcome | Incompatible | Refused | Changes | Page
    if (m.type === 'incompatible') return this.lost('incompatible')
    if (m.type === 'refused') {
      // Said, and not guessed. What is here stays until the app says otherwise, and it is the app that tries again.
      this.stopped = true
      this.tries = 0
      return this.drop(({ refused: 'noAccess', ended: 'deleted' } as Record<string, Connection>)[m.reason] ?? (m.reason as Connection))
    }
    if (m.type === 'welcome') {
      this.set('syncing')
      return device.welcome(session, m)
    }
    if (m.type === 'page') {
      await device.page(session, m)
      return this.mofu.look()
    }
    if (!(await device.receive(session, m))) return this.say(ws, { type: 'next' })
    if (session.caughtUp) this.tries = 0
    this.mofu.look()
  }
  private say(ws: WebSocket, m: Push | Next | Ask) {
    if (this.ws === ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(m))
  }

  /** @internal What was written is sent, and what is wanted is asked for. */
  look(pending: boolean, held: Part[]) {
    const { ws, session } = this
    // What is held is kept, from its last day on, and not from its first.
    const now = this.mofu.timing.now()
    if (held.length > 0 && Math.abs(now - this.stamped) > 3_600_000) (this.stamped = now), void this.mofu.device.touch(held, now).catch(report)
    if (!ws || !session?.caughtUp) return
    this.turn(async () => {
      if (this.ws !== ws) return
      for (const ask of await this.mofu.device.asks(session, held)) this.say(ws, ask)
      if (this.ws !== ws) return
      const synced = !pending && !session.inParts && session.asked.size === 0
      this.set(synced ? 'synced' : 'syncing')
      if (synced) await this.mofu.device.sweep(this.name, now - (this.mofu.options.keepDays ?? 7) * 86_400_000)
      const push = pending && (await this.mofu.device.push(session))
      if (push) this.say(ws, push)
    }).catch((e) => this.failed(ws, e))
  }

  private async failed(ws: WebSocket, e: unknown) {
    if (this.ws !== ws) return
    if (e instanceof ClientUnconfirmed) return this.mofu.stopAll()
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
  drop(status: Connection = 'offline') {
    clearTimeout(this.timer)
    this.timer = undefined
    const { ws } = this
    this.ws = this.session = undefined
    ws?.close()
    this.set(this.mofu.unconfirmed ? 'clientUnconfirmed' : status)
  }
}

export type Waiting = { signal?: AbortSignal }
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
    const here = mofu.watch(false, () => device.here(part))
    const now = (): Status => (here.current ? 'ready' : ['connecting', 'syncing', 'synced'].includes(actor.connection.current) ? 'loading' : 'unavailable')
    this.status = {
      get current() { return now() },
      // Given to others on its own, it needs no `this`.
      subscribe: (changed) => {
        let was = now()
        const look = () => now() !== was && ((was = now()), changed())
        const stops = [here.subscribe(look), actor.connection.subscribe(look)]
        return () => stops.forEach((stop) => stop())
      },
    }
  }
  /** Keeps it here and up to date, and its actor connected, from now until the function it gives is called. Nothing to wait for. */
  hold(): () => void {
    const { actor, table, partition } = this.part
    const release = this.mofu.hold([JSON.stringify([actor, table, partition])])
    const touch = () => void this.mofu.device.touch([this.part], this.mofu.timing.now()).catch(report)
    touch()
    return () => (release(), touch())
  }
  // Each ends once the rows are in the app's table, and holds the partition until then. With no network it waits; `signal` ends the
  // wait, and what does not come by waiting is an `UnavailableError`. They need no `this`: an adapter gives them on as they are.
  readonly loadNewest = (options?: Waiting): Promise<void> => this.load(async () => [], options)
  /** The page before a range, and with none before the newest that is here. */
  readonly loadOlder = ({ range, signal }: Waiting & { range?: HeldRange } = {}): Promise<void> =>
    this.load(async () => (range ? [{ before: range.after }] : this.mofu.device.before(this.part)), { signal })
  readonly loadNewer = (range: HeldRange, options?: Waiting): Promise<void> => this.load(async () => (range.through === null ? [] : [{ after: range.through }]), options)
  readonly loadAround = (arrival: number, options?: Waiting): Promise<void> => this.load(async () => [{ before: arrival }, { after: arrival }], options)
  private async load(from: () => Promise<Place[]>, { signal }: Waiting = {}): Promise<void> {
    signal?.throwIfAborted()
    const release = this.hold()
    try {
      const places = await from()
      await this.actor.wait(async () => (await this.mofu.device.read(this.part, places, this.mofu.timing.now())) || undefined, signal)
    } finally {
      release()
    }
  }
}
