// What an app is given: its sync actors, connected for as long as it wants them so. The rules are the device's
// (device.ts); here are its sockets, and who is told what.

import { adds, type Definition, type Manifest } from '@mofu-sync/definition'
import type { Changes, Incompatible, Next, Operation, Push, Value, Welcome } from '@mofu-sync/server'
import { ClientUnconfirmed, Device, type Outcome, type Session, type Transactions } from './device.ts'
import { OutOfStep } from './rows.ts'

/** What is needed of the SQLite the app runs on. A package for one gives this. */
export type Database = Transactions & {
  /** Called after a commit that may have written to the outbox, on this connection or another. */
  committed(listener: () => void): () => void
  /** Runs it for one at a time of those that have the database open. It ends when the promise it gives does. */
  alone(run: () => Promise<void>): Promise<void>
}

export type Options = {
  database: Database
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
  | 'clientUnconfirmed' // the database was set back, or is not the only one with its client id, until `startAsNewClient()`

/** An operation of the app's that was not applied. The row is already as the server has it. */
export type OperationOutcome = {
  actor: string
  table: string
  key: Record<string, Value>
  outcome:
    | { kind: 'rejected'; reason?: string }
    | { kind: 'gone' }
    | { kind: 'removed' }
    /** `values` is what it wrote, by column, and for a counter what it added; null for a delete. */
    | { kind: 'reset'; values: Record<string, Value> | null }
}

/** Letting go of a sync actor would lose what only this device has. Nothing was changed. */
export class PendingChangesError extends Error {}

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
    tables: definition.manifest.tables.map((t) => ({ ...t, actor })),
    contract: definition.digest,
    manifest: JSON.stringify(definition.manifest),
  })
  const told = await device.start(crypto.randomUUID(), (was) => adds(JSON.parse(was) as Manifest, definition.manifest))
  return new Mofu(device, options, told)
}

export class Mofu {
  /** @internal */ readonly device: Device
  /** @internal */ readonly options: Options
  /** @internal This one, of those that have the database open, sends and receives. */ sends = false
  /** @internal */ unconfirmed = false
  private actors = new Map<string, Actor>()
  private waiting = new Set<{ actor: string; last: number; done: () => void }>()
  private names = new Watched<string[]>()
  private listeners = new Set<(outcome: OperationOutcome) => void>()
  /** What nobody listened for yet. */
  private untold: OperationOutcome[] = []
  private looking = false
  private again = false
  private stop: (() => void)[] = []

  /** @internal */
  constructor(device: Device, options: Options, told: Outcome[]) {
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
      await closed
    })
    this.tell(told)
    this.look()
  }

  /** A sync actor, by its name. This alone connects to nothing and stores nothing. */
  actor(name: string): Actor {
    let actor = this.actors.get(name)
    if (!actor) this.actors.set(name, (actor = new Actor(this, name)))
    return actor
  }

  /** The outcomes of operations that were not applied. What came before anyone listened is told to the first who does. */
  outcomes(listener: (outcome: OperationOutcome) => void): () => void {
    const own = (o: OperationOutcome) => listener(o)
    this.listeners.add(own)
    for (const o of this.untold.splice(0)) own(o)
    return () => void this.listeners.delete(own)
  }

  /** The sync actors with a change of the app's they have not answered: those not connected too. */
  pending(listener: (actors: string[]) => void): () => void {
    return this.names.listen(listener)
  }

  /** Goes on as a new client, where the status is `clientUnconfirmed`. */
  async startAsNewClient(): Promise<void> {
    if (!this.unconfirmed) return
    this.tell(await this.device.startAsNewClient(crypto.randomUUID()))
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

  /** @internal */
  tell(outcomes: Outcome[]) {
    for (const { actor, op, result, reason } of outcomes) {
      if (result === 'applied') continue
      const table = this.device.table(op.table)
      const o: OperationOutcome = {
        actor, table: op.table, key: Object.fromEntries(table.key.map((c, i) => [c, op.key[i]!])),
        outcome: result === 'rejected' ? { kind: result, ...(reason !== undefined && { reason }) } : result === 'reset' ? { kind: result, values: written(op) } : { kind: result },
      }
      if (this.listeners.size === 0) this.untold.push(o)
      for (const l of [...this.listeners]) l(o)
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
        for (const w of this.waiting) {
          const left = pending.get(w.actor)
          if (!left || left.first > w.last) w.done()
        }
        for (const [name, a] of this.actors) a.look(pending.has(name))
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
    await new Promise<void>((resolve, reject) => {
      const end = (how: () => void) => () => {
        this.waiting.delete(waiting)
        signal?.removeEventListener('abort', aborted)
        how()
      }
      const aborted = end(() => reject(signal!.reason))
      const waiting = { actor, last, done: end(resolve) }
      this.waiting.add(waiting)
      signal?.addEventListener('abort', aborted)
      // It may have been answered since it was asked.
      if (signal?.aborted) aborted()
      else this.look()
    })
  }
}

const written = (op: Operation): Record<string, Value> | null =>
  op.kind === 'delete' ? null : op.kind === 'insert' ? op.values : { ...Object.fromEntries(Object.entries(op.values ?? {}).map(([c, w]) => [c, w.value])), ...Object.fromEntries(Object.entries(op.amounts ?? {}).map(([c, w]) => [c, w.amount])) }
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

  /** Holds it and stays connected to it. It does not wait to be connected: `status` says. */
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
    const outcomes = await this.turn(async () => {
      const outcomes = await this.mofu.device.letGo(this.name, discard)
      if (!outcomes) throw new PendingChangesError(`"${this.name}" has not answered every change made here`)
      this.wanted = false
      this.drop()
      return outcomes
    })
    this.mofu.tell(outcomes)
    this.mofu.look()
  }
  /** Waits until the actor has answered everything written on this device up to the call. Answered is not accepted. */
  waitForPendingWrites({ signal }: { signal?: AbortSignal } = {}): Promise<void> {
    return this.mofu.answered(this.name, signal)
  }
  status(listener: (status: Status) => void): () => void {
    return this.state.listen(listener)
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
    const m = JSON.parse(data) as Welcome | Incompatible | Changes
    if (m.type === 'incompatible') return this.lost('incompatible')
    if (m.type === 'welcome') {
      this.state.set('syncing')
      return device.welcome(session, m)
    }
    const taken = await device.receive(session, m)
    if (!taken) return this.say(ws, { type: 'next' })
    if (session.caughtUp) this.tries = 0
    this.mofu.tell(taken.outcomes)
    this.mofu.look()
  }
  private say(ws: WebSocket, m: Push | Next) {
    if (this.ws === ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(m))
  }

  /** @internal What was written is sent. */
  look(pending: boolean) {
    const { ws, session } = this
    if (!ws || !session?.caughtUp) return
    this.state.set(pending || session.aside.length > 0 ? 'syncing' : 'synced')
    if (!pending) return
    this.turn(async () => {
      if (this.ws !== ws) return
      const push = await this.mofu.device.push(session)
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
