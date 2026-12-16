// What an app is given: its sync actors, connected for as long as it wants them so. The rules are the device's
// (device.ts); here are its sockets, and who is told what.

import { adds, type Definition, type Manifest } from '@mofu-sync/definition'
import type { Ask, Changes, Incompatible, Next, Page, Push, Refused, Value, Welcome } from '@mofu-sync/server'
import { ClientUnconfirmed, Device, type OperationOutcome, type Part, type Session, type Transactions } from './device.ts'
import { OutOfStep, type Place, type Ranges } from './rows.ts'

/** What is needed of the SQLite the app runs on. A package for one gives this. */
export type Database = Transactions & {
  /** Called after a commit that may have written to the outbox, on this connection or another. */
  committed(listener: () => void): () => void
  /** Runs it for one at a time of those that have the database open. It ends when the promise it gives does. */
  alone(run: () => Promise<void>): Promise<void>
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
}

export type Status =
  | 'offline' // not connected; changes are kept and sent later
  | 'syncing' // connected, with changes still to send or to receive
  | 'synced' // nothing to send, and everything received
  | 'incompatible' // the server does not take this app's sync contract. Changes are kept, and Mofu tries again
  | 'unauthenticated' // nobody is signed in at the server, or another than the database's account. Changes are kept, and nothing is tried until `connect` is called again
  | 'refused' // the person may not connect to this sync actor. The same holds
  | 'ended' // the sync actor is no more. The same holds
  | 'clientUnconfirmed' // the database was set back, or is not the only one with its client id, until `startAsNewClient()`

/**
 * Rows of a partition that this device holds with none missing between them: those whose arrival is greater than `after`, and no
 * greater than `through`. With `after` 0 there is nothing older. With `through` null it reaches the newest, and new rows join it.
 */
export type HeldRange = { after: number; through: number | null }

/** Letting go of a sync actor would lose what only this device has. Nothing was changed. */
export class PendingChangesError extends Error {
  /** A change the actor has not answered, sent or not. */
  readonly writes = true
  /** A file the server is not known to have. This client has no files yet. */
  readonly uploads = false
}

/** Listeners told now, where there is something to tell, and on each change. */
class Watched<T> {
  value?: T
  private listeners = new Set<(value: T) => void>()
  set(value: T) {
    if (JSON.stringify(value) === JSON.stringify(this.value)) return
    this.value = value
    for (const l of [...this.listeners]) l(value)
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
  private names = new Watched<string[]>()
  private listeners = new Set<(outcome: OperationOutcome) => unknown>()
  private telling = false
  private tellAgain = false
  /** Those a listener failed on. They are told again to one that listens anew, or when the app is next opened. */
  private failed = new Set<number>()
  private looking = false
  private again = false
  private stop: (() => void)[] = []

  /** @internal */
  constructor(device: Device, options: Options) {
    this.device = device
    this.options = options
    this.stop.push(options.database.committed(() => this.look()))
    const online = () => this.reconnect()
    globalThis.addEventListener?.('online', online)
    this.stop.push(() => globalThis.removeEventListener?.('online', online))
    const closed = new Promise<void>((done) => this.stop.push(done))
    let over = false
    this.stop.push(() => (over = true))
    void options.database.alone(async () => {
      if (over) return
      this.sends = true
      this.reconnect()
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
        for (const w of [...this.waiting]) await w()
        for (const [name, a] of this.actors) a.look(pending.has(name))
        void this.tell()
      }
      // In one step with finding that nobody asked again.
      this.looking = false
    })().catch((e) => {
      this.looking = false
      report(e)
    })
  }
  /** @internal */
  async answered(actor: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    const last = (await this.device.pending()).get(actor)?.last
    if (last === undefined) return
    await this.until(async () => {
      const left = (await this.device.pending()).get(actor)
      return !left || left.first > last || undefined
    }, signal)
  }
  /** @internal Tells what is found now, and each time it is something else. */
  watch<T>(find: () => Promise<T>, listener: (value: T) => void): () => void {
    const found = new Watched<T>()
    const look = async () => found.set(await find())
    const stop = found.listen(listener)
    this.waiting.add(look)
    this.look()
    return () => (stop(), void this.waiting.delete(look))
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
  private state = new Watched<Status>()
  /** What is done for this actor is done one thing at a time, in the order it came. */
  private last: Promise<unknown> = Promise.resolve()

  /** @internal */
  constructor(mofu: Mofu, name: string) {
    this.mofu = mofu
    this.name = name
    this.state.set('offline')
  }

  /** Holds it and stays connected to it. It does not wait to be connected: `status` says. Called again, it tries again where it was refused. */
  async connect(): Promise<void> {
    this.wanted = true
    this.begin()
  }
  /** Its rows stay, and what the app writes to them is recorded, and sent once connected again. */
  async disconnect(): Promise<void> {
    this.wanted = false
    this.drop()
  }
  /** Its rows are removed from this device; nothing is deleted on the server. */
  async letGo({ discard = false } = {}): Promise<void> {
    await this.turn(async () => {
      if (!(await this.mofu.device.letGo(this.name, discard))) throw new PendingChangesError(`"${this.name}" has not answered every change made here`)
      this.wanted = false
      this.drop()
    })
    this.mofu.look()
  }
  /** Waits until the actor has answered everything written on this device up to the call. Answered is not accepted. */
  waitForPendingWrites({ signal }: { signal?: AbortSignal } = {}): Promise<void> {
    return this.mofu.answered(this.name, signal)
  }
  status(listener: (status: Status) => void): () => void {
    return this.state.listen(listener)
  }
  /** One partition of a table, or the whole of one that is held by the page and not partitioned. */
  partition(table: string, value: string | number | null = null): Partition {
    const { partitionBy, paged } = this.mofu.device.table(table)
    if (!partitionBy && !paged) throw new Error(`"${table}" is held whole`)
    if (!partitionBy !== (value === null)) throw new Error(partitionBy ? `"${table}" is partitioned: say which partition` : `"${table}" is not partitioned`)
    return new Partition(this.mofu, { actor: this.name, table, partition: value })
  }
  /** Rows by their keys, brought in over the socket and held from then on. One that is not there is passed over. */
  async fetch(table: string, keys: Record<string, Value>[]): Promise<void> {
    const { device } = this.mofu
    const of = keys.map((k) => device.table(table).key.map((c) => {
      if (k[c] === undefined || k[c] === null) throw new Error(`a key of "${table}" has its "${c}"`)
      return k[c]
    }))
    await device.fetch(this.name, table, of)
    await this.mofu.until(async () => (await device.fetched(this.name, table, of)) || undefined)
  }

  private turn<T>(body: () => Promise<T>): Promise<T> {
    const made = this.last.then(body)
    this.last = made.catch(() => {})
    return made
  }

  /** @internal Connects now, where it is to be connected and is not. */
  begin() {
    if (!this.wanted || !this.mofu.sends || this.mofu.unconfirmed || this.ws || this.opening) return
    clearTimeout(this.timer)
    this.opening = true
    this.turn(async () => {
      const { session, hello } = await this.mofu.device.open(this.name)
      const url = `${this.mofu.options.server}/${this.name}`
      const ws = await (this.mofu.options.socket?.(url) ?? new WebSocket(url))
      this.opening = false
      // It was disconnected meanwhile.
      if (!this.wanted || !this.mofu.sends || this.mofu.unconfirmed) return ws.close()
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
      this.wanted = false
      this.tries = 0
      return this.drop(m.reason)
    }
    if (m.type === 'welcome') {
      this.state.set('syncing')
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
  look(pending: boolean) {
    const { ws, session } = this
    if (!ws || !session?.caughtUp) return
    this.turn(async () => {
      if (this.ws !== ws) return
      for (const ask of await this.mofu.device.asks(session)) this.say(ws, ask)
      if (this.ws !== ws) return
      this.state.set(pending || session.inParts || session.asked.size > 0 ? 'syncing' : 'synced')
      const push = pending && (await this.mofu.device.push(session))
      if (push) this.say(ws, push)
    }).catch((e) => this.failed(ws, e))
  }

  private async failed(ws: WebSocket, e: unknown) {
    if (this.ws !== ws) return
    if (e instanceof ClientUnconfirmed) return this.mofu.stopAll()
    report(e)
    // What it has does not fit what it is sent: it takes the actor whole.
    if (e instanceof OutOfStep) await this.mofu.device.giveUpCursor(this.name).catch(report)
    if (this.ws === ws) this.lost('offline')
  }
  /** The connection ended, and not by the app's wish. It is tried again, less and less often. */
  private lost(status: 'offline' | 'incompatible') {
    this.drop(status)
    if (!this.wanted) return
    const most = status === 'incompatible' ? 300_000 : 30_000
    this.timer = setTimeout(() => this.begin(), Math.random() * Math.min(most, 500 * 2 ** this.tries++))
  }
  /** @internal */
  drop(status: Status = 'offline') {
    clearTimeout(this.timer)
    const { ws } = this
    this.ws = this.session = undefined
    ws?.close()
    this.state.set(this.mofu.unconfirmed ? 'clientUnconfirmed' : status)
  }
}

/** One partition of a table, in one sync actor: a channel's messages. What is wanted of it is kept, and asked for whenever there is a connection. */
export class Partition {
  private mofu: Mofu
  private part: Part
  /** @internal */
  constructor(mofu: Mofu, part: Part) {
    this.mofu = mofu
    this.part = part
  }
  /** Takes its newest page, or all of it where the table is not paged, and every new row from now on. */
  async want(): Promise<HeldRange | undefined> {
    await this.mofu.device.want(this.part)
    return this.come([])
  }
  /** Takes the page before a range, and without one the page before the newest range as it is now. Asked twice before it has come, it is the same page. */
  async older(range?: HeldRange): Promise<HeldRange | undefined> {
    return this.come(await this.mofu.device.read(this.part, range && [{ before: range.after }]))
  }
  /** Takes the page after a range. */
  async newer(range: HeldRange): Promise<HeldRange | undefined> {
    return this.come(await this.mofu.device.read(this.part, range.through === null ? [] : [{ after: range.through }]))
  }
  /** Takes a page on each side of an arrival, with the newest page: where someone stopped reading, say. */
  async around(arrival: number): Promise<HeldRange | undefined> {
    await this.mofu.device.want(this.part)
    return this.come(await this.mofu.device.read(this.part, [{ before: arrival }, { after: arrival }]))
  }
  /** What is held, the oldest first, now and on each change: between one range and the next there may be rows that are not. */
  ranges(listener: (ranges: HeldRange[]) => void): () => void {
    return this.mofu.watch(async () => (await this.mofu.device.ranges(this.part)).map(range), listener)
  }
  /** Stops receiving it, and removes its rows from this device. What was written to them is still sent. */
  async letGo(): Promise<void> {
    await this.mofu.device.unwant(this.part)
    this.mofu.look()
  }
  /** The range that has a place, once it has come, and with no place the newest. It is none where the partition was let go of. */
  private async come(places: Place[]): Promise<HeldRange | undefined> {
    await this.mofu.until(async () => (await this.mofu.device.has(this.part, places)) || undefined)
    const at = places.map((p) => ('before' in p ? p.before : p.after))[0] ?? Infinity
    const found = (await this.mofu.device.ranges(this.part)).find(([after, through]) => after <= at && (through === null || at <= through))
    return found && range(found)
  }
}
