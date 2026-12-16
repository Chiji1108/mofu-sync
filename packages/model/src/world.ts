// A world to run the model in: an actor, some devices, a socket for each,
// and steps that fast-check chooses the order of. It also holds what the
// checks are made against, which is no partition of the protocol.

import { Actor, Device, Projection, additive, emptyDb, sees, show, type Visibility, type Col, type Column, type Contract, type Db, type Rec, type Rows, type Rules, type Say, type Socket, type Table, type Value } from './model.ts'

// `exclude` and `include` stand for what the app's check says of who is sent the row: everyone but some, or some only.
type Values = { a: number; b: Value; n: number; doc: number[]; partition: string; parentKey: string; exclude: number[]; include?: number[] }

export type Step =
  | ({ do: 'insert'; d: number; table: Table; key: string; bad: boolean } & Values)
  | { do: 'set'; d: number; table: Table; key: string; col: Col; value: Value; bad: boolean }
  | { do: 'add'; d: number; table: Table; key: string; amount: number; bad: boolean }
  | { do: 'merge'; d: number; table: Table; key: string; payload: number[]; bad: boolean }
  | { do: 'elements'; d: number; table: Table; key: string; value: number[]; bad: boolean }
  | { do: 'delete'; d: number; table: Table; key: string; bad: boolean }
  | { do: 'connect' | 'disconnect' | 'push' | 'actorReads' | 'deviceReads'; d: number }
  // The device's connection is lost and it connects again, while the actor still has the socket and what was sent on it; the actor reads from such a socket.
  | { do: 'reopen' | 'actorReadsEarlier'; d: number }
  | { do: 'want' | 'unwant' | 'letGo' | 'older'; d: number; partition: string }
  | { do: 'around'; d: number; partition: string; at: number }
  | { do: 'fetch'; d: number; key: string }
  | { do: 'identity'; d: number; identity: number }
  // What is relayed and not stored. `exclude` and `bad` stand for the app's check.
  | { do: 'present'; d: number; speaker: number; value: number | null; exclude: number[]; bad: boolean }
  | { do: 'shout'; d: number; exclude: number[]; bad: boolean }
  | { do: 'serverShout' }
  | ({ do: 'serverInsert'; table: Table; key: string } & Values)
  | { do: 'serverSet'; table: Table; key: string; col: Col; value: Value }
  | { do: 'serverAdd'; table: Table; key: string; amount: number }
  | { do: 'serverMerge'; table: Table; key: string; payload: number[] }
  | { do: 'serverRestart'; table: Table; key: string; col: Column; value: Value }
  | { do: 'serverDelete'; table: Table; key: string }
  | { do: 'forget' | 'actorBackup' | 'actorRestore' }
  // The actor is stopped and starts again, its sockets kept open by the host; a restore raises the epoch, and has not yet taken the actor back.
  | { do: 'actorStarts' | 'raiseEpoch' }
  // The device's database is copied, and put back as the copy with the app started again; the app goes on as a new client, where it was found to be set back.
  | { do: 'deviceBackup' | 'deviceRestore' | 'startAsNewClient'; d: number }
  // The server is deployed with another contract, one that only adds or one that does not; it goes back to the one before; a device's app is updated to the newest build.
  | { do: 'deploy'; breaking: boolean }
  | { do: 'rollback' }
  | { do: 'update'; d: number }
  // The newest build of the app becomes one made for the contract the server has now.
  | { do: 'release' }
  // The server deployed with other resolutions. No device is told: a resolution is no part of what they agree on.
  | { do: 'rules'; rules: Rules }
  // Time passes; and a device's clock is set so far ahead of the server's, or behind it.
  | { do: 'pass'; time: number }
  | { do: 'clock'; d: number; ahead: number }
  // A push read a second time.
  | { do: 'replay'; d: number }
  // The actor delivers what its rows have come to downstream, so many at most; a projection reads one record of those waiting, and may be given it again;
  // the actor is asked for everything once more, after the stream forgot what was waiting or for no reason.
  | { do: 'deliverDownstream'; outcome: 'stored' | 'lost' | 'unknown'; most?: number }
  | { do: 'read'; i: number; again?: boolean }
  | { do: 'tellAgain'; forgotten: boolean }

const closed = (): Socket => ({ open: false, welcomed: false, identity: 0, up: [], down: [], conn: 0, presences: {} })

export class World {
  actor = new Actor()
  devices: Device[]
  socks: Socket[]
  /** The actor's epoch, kept outside it. */
  epoch = 0
  /** What the actor has delivered downstream and no one has read, and a projection that reads it. */
  stream: Rec[] = []
  projection = new Projection()
  /** A copy of the actor, to restore it from. */
  actorCopy?: { version: number }
  /** The running actor has raised its epoch to be restored, and was not stopped since. */
  private restoring = false
  /** The actor was ever another than the one before. */
  private actorChanged = false
  /** The highest version reached under each epoch. */
  private reached = new Map<number, number>()
  /** A copy of each device's database, to set it back to; which were ever set back; and the number of the next client. */
  private deviceCopies: (Device | undefined)[] = []
  private setBack = new Set<number>()
  private nextClient: number
  private nextMade = 1
  /** The contract of the newest build, the server's before its last deploy, and the one each operation was recorded under. */
  private release: Contract = { family: 0, level: 0 }
  private previous?: Contract
  private families = 0
  private madeUnder = new Map<string, Contract>()
  /** The actor whose rows a device had when each operation was made, where it held any. */
  private madeOn = new Map<string, number | null>()
  private resetByUpdate = false
  /** A device was let in as another than before. */
  private letInAnew = false
  /** The cursor each device had, and for which actor and identity, to see that it does not go back. */
  private last: ({ actor: number; identity: number; cursor: number } | undefined)[] = []
  problems: string[] = []
  /** How far each device's clock is ahead of the server's. */
  private ahead: number[] = []
  /** Sockets a device has left that the actor has not yet found closed, oldest first; and those among them that a later hello of the device has been read after. */
  private earlier: Socket[][] = []
  private superseded = new Set<Socket>()
  /** Every step taken, in order: a world made anew and given these ends as this one has. */
  history: Step[] = []
  /** What each device's socket has said of itself and the check let through, by speaker; and every event said, by its number. */
  private present: Record<number, { value: number; exclude: number[] }>[]
  private events = new Map<number, { from: number | null; identity: number | null; exclude: number[]; bad: boolean }>()
  private nextEvent = 1

  /** The first two devices are one identity's, the rest another's. */
  constructor(n: number) {
    this.devices = Array.from({ length: n }, (_, i) => new Device(i + 1, i < 2 ? 1 : 2))
    this.socks = this.devices.map(closed)
    this.nextClient = n + 1
    this.present = this.devices.map(() => ({}))
  }

  step(s: Step) {
    this.history.push(s)
    this.run(s)
    // One epoch has one history: under it the actor's version does not go back.
    const was = this.reached.get(this.actor.epoch) ?? 0
    if (this.actor.version < was) this.problems.push(`under epoch ${this.actor.epoch} the actor went back from ${was} to ${this.actor.version}`)
    this.reached.set(this.actor.epoch, Math.max(was, this.actor.version))
    for (const dev of this.devices) for (const o of dev.outbox) o.made ??= this.nextMade++
    for (const dev of this.devices) for (const o of dev.outbox) if (!this.madeUnder.has(`${dev.id}:${o.seq}`)) this.madeUnder.set(`${dev.id}:${o.seq}`, dev.contract)
    for (const dev of this.devices) for (const o of dev.outbox) if (!this.madeOn.has(`${dev.id}:${o.seq}`)) this.madeOn.set(`${dev.id}:${o.seq}`, dev.actorId)
  }

  /** The server's contract is another: a socket it no longer takes is closed before anything is read from it or sent to it. */
  private deployed(contract: Contract) {
    this.actor.contract = contract
    this.socks.forEach((sock, d) => {
      if (sock.open && sock.contract && !additive(sock.contract, contract)) this.close(d)
      if ((this.earlier[d] ?? []).some((e) => e.contract && !additive(e.contract, contract))) this.drop(d)
    })
  }

  /** The actor starts, and reads its epoch. Where it is another, the sockets the host kept are closed. */
  private starts() {
    this.restoring = false
    const id = this.actor.id
    this.actor.start(this.epoch)
    if (this.actor.id === id) return
    this.actorChanged = true
    // What was told of the actor before is of another. How a projection learns of that is not modelled: version 1 restores none.
    this.stream = []
    this.projection = new Projection()
    this.devices.forEach((_, d) => (this.drop(d), this.close(d)))
  }

  private run(s: Step) {
    for (const [d, dev] of this.devices.entries()) dev.now = this.actor.now + (this.ahead[d] ?? 0)
    switch (s.do) {
      case 'serverInsert': return this.actor.serverWrite({ ...s, kind: 'insert' })
      case 'serverSet': return this.actor.serverWrite({ ...s, kind: 'set' })
      case 'serverAdd': return this.actor.serverWrite({ ...s, kind: 'add' })
      case 'serverMerge': return this.actor.serverWrite({ ...s, kind: 'merge' })
      case 'serverRestart': return this.actor.serverWrite({ ...s, kind: 'restart' })
      case 'serverDelete': return this.actor.serverWrite({ ...s, kind: 'delete' })
      case 'rules': return void (this.actor.rules = s.rules)
      case 'pass': return void (this.actor.now += s.time)
      case 'clock': return void (this.ahead[s.d] = s.ahead)
      case 'release': return void (this.release = this.actor.contract)
      case 'deploy':
        this.previous = this.actor.contract
        this.release = s.breaking ? { family: ++this.families, level: 0 } : { family: this.release.family, level: this.release.level + 1 }
        return this.deployed(this.release)
      case 'rollback':
        if (!this.previous) return
        this.deployed(this.previous)
        this.previous = undefined
        return
      case 'serverShout': {
        this.events.set(this.nextEvent, { from: null, identity: null, exclude: [], bad: false })
        return this.actor.broadcast(this.nextEvent++)
      }
      case 'forget': return this.actor.expire()
      case 'actorBackup': {
        const { sockets: _, ...rest } = this.actor
        this.actorCopy = structuredClone(rest)
        return
      }
      case 'actorRestore': {
        if (!this.actorCopy) return
        // The epoch is raised first, outside the actor. The actor itself comes back as it was, id and all, and starts.
        if (!this.restoring) this.epoch++
        // The resolutions and the contract are the server's code, not the actor's storage: a restore leaves them.
        Object.assign(this.actor, structuredClone(this.actorCopy), { sockets: new Map(), rules: this.actor.rules, contract: this.actor.contract, now: this.actor.now })
        return this.starts()
      }
      case 'raiseEpoch':
        // The actor goes on until it goes back. Stopped before that, it starts under an epoch raised for nothing, and a restore tried again raises it again.
        if (!this.actorCopy) return
        this.epoch++
        this.restoring = true
        return
      case 'actorStarts': return this.starts()
      case 'deliverDownstream': {
        const { records, told } = this.actor.deliverDownstream(s.most)
        // A call may fail, or store everything and not say so.
        if (s.outcome !== 'lost') this.stream.push(...records)
        if (s.outcome === 'stored') this.actor.told = told
        return
      }
      case 'tellAgain':
        if (s.forgotten) this.stream = []
        return this.actor.tellAgain()
      case 'read': {
        if (this.stream.length === 0) return
        // Records are read in no order, and one whose reading was not acknowledged is read again.
        const i = s.i % this.stream.length
        const r = this.stream[i]!
        if (!s.again) this.stream.splice(i, 1)
        return this.projection.read(structuredClone(r))
      }
    }
    const dev = this.devices[s.d]!
    const sock = this.socks[s.d]!
    switch (s.do) {
      case 'insert': return dev.insert(s.table, s.key, s)
      case 'set': return dev.set(s.table, s.key, s.col, s.value, s.bad)
      case 'add': return dev.add(s.table, s.key, s.amount, s.bad)
      case 'merge': return dev.merge(s.table, s.key, s.payload, s.bad)
      case 'elements': return dev.elements(s.table, s.key, s.value, s.bad)
      case 'delete': return dev.delete(s.table, s.key, s.bad)
      case 'want': return dev.want(s.partition)
      case 'unwant': return dev.unwant(s.partition)
      case 'letGo': return dev.letGo(s.partition)
      case 'older': return dev.older(sock.open ? sock : undefined, s.partition)
      case 'around': return dev.around(sock.open ? sock : undefined, s.partition, s.at)
      case 'fetch': return dev.fetch(sock.open ? sock : undefined, s.key)
      case 'present': return dev.present(sock.open ? sock : undefined, s.speaker, s.value, s.exclude, s.bad)
      case 'shout': {
        this.events.set(this.nextEvent, { from: s.d, identity: null, exclude: s.exclude, bad: s.bad })
        return dev.shout(sock.open ? sock : undefined, this.nextEvent++, s.exclude, s.bad)
      }
      case 'identity':
        if (dev.identity === s.identity) return
        this.close(s.d)
        dev.identity = s.identity
        this.letInAnew = true
        return
      case 'update':
        // The app starts again as the newest build.
        this.close(s.d)
        if (!additive(dev.contract, this.release)) this.resetByUpdate = true
        return this.updated(s.d, this.release)
      case 'deviceBackup': return void (this.deviceCopies[s.d] = structuredClone(dev))
      case 'deviceRestore': {
        const copy = this.deviceCopies[s.d]
        if (!copy) return
        // What was sent before may still be on its way, from a socket the actor has not found closed.
        if (sock.open && sock.welcomed && copy.id === dev.id) {
          ;(this.earlier[s.d] ??= []).push(sock)
          sock.down = []
          this.present[s.d] = {}
          dev.disconnected()
          this.socks[s.d] = closed()
        } else this.close(s.d)
        if (copy.id !== dev.id) this.drop(s.d)
        this.setBack.add(s.d)
        // What is not in the database stays: who is signed in, the build, the clock, and what the app was told and says.
        const { identity, contract, now, told, discarded, heard, mine } = dev
        Object.assign(dev, structuredClone(copy), { identity, now, told, discarded, heard, mine, caughtUp: false, welcomed: false, others: {}, incompatible: false, unconfirmed: false })
        if (!additive(dev.contract, contract)) this.resetByUpdate = true
        this.updated(s.d, contract)
        // A seq given since the copy will be given again, to another operation.
        for (const made of [this.madeUnder, this.madeOn]) for (const id of made.keys()) if (id.startsWith(`${dev.id}:`) && Number(id.split(':')[1]) > dev.lastSeq) made.delete(id)
        this.last[s.d] = undefined
        return
      }
      case 'startAsNewClient':
        if (!dev.unconfirmed) return
        this.close(s.d)
        this.drop(s.d)
        return dev.startAsNewClient(this.nextClient++)
      case 'connect':
        if (sock.open || dev.unconfirmed) return
        this.socks[s.d] = { ...closed(), open: true }
        return dev.connect(this.socks[s.d]!)
      case 'disconnect': return this.close(s.d)
      case 'reopen': {
        if (!sock.open) return
        // A socket the actor never welcomed was never the client's socket: it is only closed.
        if (!sock.welcomed) {
          this.close(s.d)
          this.socks[s.d] = { ...closed(), open: true }
          return dev.connect(this.socks[s.d]!)
        }
        ;(this.earlier[s.d] ??= []).push(sock)
        sock.down = []
        this.present[s.d] = {}
        dev.disconnected()
        this.socks[s.d] = { ...closed(), open: true }
        return dev.connect(this.socks[s.d]!)
      }
      case 'actorReadsEarlier': {
        const old = this.earlier[s.d]?.[0]
        if (!old) return
        const m = old.up.shift()
        // With nothing left to read, the actor finds the socket closed.
        if (!m) return this.drop(s.d, 1)
        const before = JSON.stringify([this.actor.version, [...this.actor.outcomes], old.down.length])
        if (m.type === 'push') this.actor.push(dev.id, m, old)
        else if (m.type === 'ask') this.actor.ask(old, m)
        // Once the device's later hello is read, what an earlier socket carries changes nothing and is answered with nothing.
        if (this.superseded.has(old) && before !== JSON.stringify([this.actor.version, [...this.actor.outcomes], old.down.length])) this.problems.push(`a ${m.type} read from an earlier socket of device ${dev.id} was acted on`)
        return
      }
      case 'push': return sock.open ? dev.push(sock) : undefined
      case 'actorReads': {
        const m = sock.open ? sock.up.shift() : undefined
        if (!m) return
        if (m.type === 'hello') {
          this.actor.hello(sock, m)
          for (const e of this.earlier[s.d] ?? []) {
            this.superseded.add(e)
            if (e.open) this.problems.push(`an earlier socket of device ${dev.id} was left open`)
          }
        } else if (m.type === 'push') {
          // Nothing is read from a socket whose contract the actor does not take, and no operation is applied that the actor would read differently.
          if (!sock.contract || !additive(sock.contract, this.actor.contract)) this.problems.push(`a push of device ${dev.id} was read under a contract the actor does not take`)
          for (const o of m.ops) if (!additive(this.madeUnder.get(`${dev.id}:${o.seq}`)!, this.actor.contract)) this.problems.push(`operation ${o.seq} of device ${dev.id} was recorded under a contract the actor does not read`)
          // Its versions say nothing to another actor than the one whose rows it was made on.
          for (const o of m.ops) if ((this.madeOn.get(`${dev.id}:${o.seq}`) ?? this.actor.id) !== this.actor.id) this.problems.push(`operation ${o.seq} of device ${dev.id} was made on the rows of another actor`)
          if (m.ops.length === 0) this.problems.push(`device ${dev.id} pushed a batch with nothing in it`)
          sock.lastPush = m
          this.actor.push(dev.id, m)
        } else if (m.type === 'say') this.said(s.d, sock, m)
        else this.actor.ask(sock, m)
        return
      }
      case 'replay':
        // The last push of this socket, read again.
        if (sock.open && sock.lastPush) this.actor.push(dev.id, structuredClone(sock.lastPush))
        return
      case 'deviceReads': {
        const m = sock.open ? sock.down.shift() : undefined
        if (!m) return
        const told = dev.told.length
        const heard = dev.heard.length
        const made = new Map(dev.outbox.map((o) => [o.seq, o.made]))
        dev.receive(m, sock)
        // Told that its contract is not taken, the socket is closed: the device tries again later.
        if (dev.incompatible) return this.close(s.d)
        if (dev.unconfirmed) {
          if (!this.setBack.has(s.d)) this.problems.push(`device ${dev.id} was taken to be set back, and was not`)
          return this.close(s.d)
        }
        for (const h of dev.heard.slice(heard)) {
          // An event is heard from whoever the actor says, never by its sender, by one it excludes, or if the check refused it.
          const e = this.events.get(h.event)!
          if (e.bad || e.from === s.d || e.exclude.includes(sock.identity) || h.identity !== e.identity) this.problems.push(`device ${dev.id} heard event ${h.event} as from ${h.identity}`)
        }
        // What the app was told is what the actor did.
        for (const [seq, result] of dev.told.slice(told)) {
          const did = this.actor.outcomes.get(`${dev.id}:${seq}`)
          if (result !== 'removed' && did !== undefined && this.actor.applied.get(`${dev.id}:${seq}`) !== made.get(seq)) this.problems.push(`device ${dev.id} was told ${result} of operation ${seq}, and the actor applied another of that seq`)
          // A reset is told of what the actor answered so, a write to a column restarted since; or, after an actor was restored, only of what the actor as it now is never applied.
          const lost = this.actorChanged || this.resetByUpdate
          if (result === 'reset' ? did !== 'reset' && (!(lost || this.letInAnew) || did !== undefined) : result === 'removed' ? !lost : result !== did) this.problems.push(`device ${dev.id} was told ${result} of operation ${seq}; the actor did ${did}`)
        }
        return
      }
    }
  }

  /**
   * A device's app is another build. What a reset says was never sent the
   * actor has not applied, but where the database was set back: the device is
   * reset before it can ask. That is a stated limit.
   */
  private updated(d: number, contract: Contract) {
    const dev = this.devices[d]!
    const told = dev.told.length
    dev.update(contract)
    for (const [seq, result] of dev.told.slice(told)) {
      if (result === 'reset' && !this.setBack.has(d) && this.actor.outcomes.has(`${dev.id}:${seq}`)) this.problems.push(`device ${dev.id} was told that operation ${seq} was never sent, and the actor applied it`)
    }
  }

  /** The actor reads something said. It changes nothing that is stored. */
  private said(d: number, sock: Socket, m: Say) {
    const before = this.actor.version
    if ('event' in m) this.events.get(m.event)!.identity = sock.identity
    else if (!m.bad) {
      if (m.presence === null) delete this.present[d]![m.speaker]
      else this.present[d]![m.speaker] = { value: m.presence, exclude: m.exclude }
    }
    this.actor.say(sock, m)
    if (before !== this.actor.version) this.problems.push('something said was stored')
  }

  /** The actor finds a device's earlier sockets closed: the first `n` of them, or all. */
  private drop(d: number, n = Infinity) {
    for (const old of (this.earlier[d] ?? []).splice(0, n)) {
      if (!old.open) continue
      old.open = false
      this.actor.closed(old)
    }
  }

  private close(d: number) {
    const sock = this.socks[d]!
    if (!sock.open) return
    sock.open = false
    this.present[d] = {}
    this.actor.closed(sock)
    sock.up = []
    sock.down = []
    this.devices[d]!.disconnected()
  }

  /** Let every message through, every log empty out and every wanted partition be taken up. Throws if that never happens. */
  settle() {
    // Every app is updated to a build the server takes.
    this.step({ do: 'release' })
    this.devices.forEach((dev, d) => {
      if (!additive(dev.contract, this.actor.contract)) this.step({ do: 'update', d })
    })
    for (let round = 0; round < 60; round++) {
      let quiet = true
      this.devices.forEach((dev, d) => {
        while (this.earlier[d]?.length) this.step({ do: 'actorReadsEarlier', d })
        if (dev.unconfirmed) this.step({ do: 'startAsNewClient', d })
        if (!this.socks[d]!.open) {
          this.step({ do: 'connect', d })
          quiet = false
        }
        for (let i = 0; i < 1000; i++) {
          const sock = this.socks[d]!
          if (sock.up.length === 0 && sock.down.length === 0) break
          this.step({ do: 'actorReads', d })
          this.step({ do: 'deviceReads', d })
          quiet = false
        }
        this.step({ do: 'push', d })
        const held = dev.fetching.size === 0 && [...dev.wanted].every((p) => dev.head(p) && !dev.pages.get(p)?.length)
        if (this.socks[d]!.up.length > 0 || dev.outbox.length > 0 || !dev.caughtUp || !held) quiet = false
      })
      if (quiet) break
      if (round === 59) throw new Error('the world does not settle')
    }
    while (this.actor.told.through < this.actor.version || !this.actor.told.all) this.step({ do: 'deliverDownstream', outcome: 'stored', most: 3 })
    while (this.stream.length > 0) this.step({ do: 'read', i: 0 })
  }

  /** What a device should hold as confirmed: what the actor held for it at its cursor. */
  private expected(dev: Device): Db {
    const out = emptyDb()
    if (dev.cursor === null) return out
    const then = this.actor.history.get(dev.cursor)!
    const see = (r: { visibility: Visibility }) => sees(r.visibility, dev.syncedIdentity)
    for (const [k, r] of then.t) if (see(r)) out.t.set(k, r)
    for (const [k, r] of then.m) if (see(r) && dev.holds(r.partition!, r.arrival)) out.m.set(k, r)
    for (const [k, r] of then.c) if (see(r) && out.m.has(r.parent!.key)) out.c.set(k, r)
    return out
  }

  /** What must hold at every step. Returns what does not. */
  check(): string[] {
    const out = [...this.problems, ...this.actor.twice, ...this.actor.astray, ...this.actor.leaks, ...this.actor.lost, ...this.actor.stale]
    this.devices.forEach((dev, d) => {
      // A device that last spoke to another actor holds what it held until the actor's rows arrive.
      if (dev.cursor === null || dev.actorId !== this.actor.id) return
      const want = this.expected(dev)
      for (const t of ['t', 'm', 'c'] as const) {
        if (show(want[t]) !== show(dev.confirmed[t])) out.push(`device ${dev.id} at ${dev.cursor}, table ${t}: actor had ${show(want[t])}, device holds ${show(dev.confirmed[t])}`)
      }
      // The cursor does not go back, for one actor and one identity.
      const was = this.last[d]
      if (was && was.actor === dev.actorId && was.identity === dev.syncedIdentity && dev.cursor < was.cursor) out.push(`device ${dev.id}: the cursor went back from ${was.cursor} to ${dev.cursor}`)
      this.last[d] = { actor: dev.actorId, identity: dev.syncedIdentity, cursor: dev.cursor }
    })
    // With nothing on its way, each connected device has heard of the others exactly what each last said and it may see.
    const live = (d: number) => this.socks[d]!.open && this.socks[d]!.welcomed && this.devices[d]!.welcomed
    if (this.socks.every((s) => s.up.length === 0 && s.down.length === 0) && this.earlier.every((e) => !e || e.length === 0)) {
      this.devices.forEach((dev, d) => {
        const want: Record<string, { identity: number; value: number }> = {}
        if (live(d)) {
          this.socks.forEach((other, o) => {
            if (o === d || !live(o)) return
            for (const [speaker, p] of Object.entries(this.present[o]!)) {
              if (!p.exclude.includes(this.socks[d]!.identity)) want[`${other.conn}:${speaker}`] = { identity: other.identity, value: p.value }
            }
          })
        }
        const sort = (o: object) => JSON.stringify(Object.entries(o).sort(([x], [y]) => (x < y ? -1 : 1)))
        if (sort(want) !== sort(dev.others)) out.push(`device ${dev.id} should know of ${sort(want)} as present, and knows of ${sort(dev.others)}`)
      })
    }
    return out
  }

  /** What must hold once settled. Returns what does not. */
  differences(): string[] {
    const out = this.check()
    for (const dev of this.devices) {
      if (dev.outbox.length > 0) out.push(`device ${dev.id}: ${dev.outbox.length} operations still in the outbox`)
      if (dev.cursor !== this.actor.version || dev.actorId !== this.actor.id || dev.syncedIdentity !== dev.identity) out.push(`device ${dev.id} is not where the actor is`)
    }
    // A projection that has read everything delivered downstream holds what the actor holds, and for the same identities.
    const { db } = this.projection
    const kept = (rows: Rows) => show(rows) + JSON.stringify([...rows].sort(([x], [y]) => (x < y ? -1 : 1)).map(([, r]) => r.visibility))
    for (const t of ['t', 'm', 'c'] as const) {
      const there = new Map([...this.actor.db[t]].filter(([, r]) => r.n !== this.actor.large))
      if (kept(db[t]) !== kept(there)) out.push(`table ${t}: the actor has ${kept(there)}, the projection ${kept(db[t])}`)
    }
    return out
  }
}
