// A world to run the model in: an actor, some devices, a socket for each,
// and steps that fast-check chooses the order of. It also holds what the
// checks are made against, which is no part of the protocol.

import { Actor, Device, Reader, emptyDb, show, type Col, type Db, type Rec, type Socket, type Table } from './model.ts'

type Values = { a: number; b: number; n: number; part: string; parentKey: string; keep: number[] }

export type Step =
  | ({ do: 'insert'; d: number; table: Table; key: string; bad: boolean } & Values)
  | { do: 'set'; d: number; table: Table; key: string; col: Col; value: number; bad: boolean }
  | { do: 'add'; d: number; table: Table; key: string; amount: number; bad: boolean }
  | { do: 'delete'; d: number; table: Table; key: string; bad: boolean }
  | { do: 'connect' | 'disconnect' | 'push' | 'actorReads' | 'deviceReads' | 'backup' | 'restore'; d: number }
  | { do: 'want' | 'unwant' | 'letGo' | 'older'; d: number; part: string }
  | { do: 'fetch'; d: number; key: string }
  | { do: 'identity'; d: number; identity: number }
  | ({ do: 'serverInsert'; table: Table; key: string } & Values)
  | { do: 'serverSet'; table: Table; key: string; col: Col; value: number }
  | { do: 'serverAdd'; table: Table; key: string; amount: number }
  | { do: 'serverDelete'; table: Table; key: string }
  | { do: 'trim' | 'forget' | 'actorBackup' | 'actorRestore' }
  // A push read a second time; the actor handing its entries on; a reader reading one record of those waiting.
  | { do: 'replay'; d: number }
  | { do: 'handOn'; outcome: 'stored' | 'lost' | 'unknown' }
  | { do: 'read'; i: number }

const closed = (): Socket => ({ open: false, welcomed: false, identity: 0, up: [], down: [] })

export class World {
  actor = new Actor()
  devices: Device[]
  socks: Socket[]
  clock = 0
  /** The actor's epoch, kept outside it. */
  epoch = 0
  /** What the actor has handed on and no reader has read, and one reader. */
  stream: Rec[] = []
  reader = new Reader()
  /** A copy of the actor, to put it back from. */
  actorCopy?: { version: number }
  private deviceCopies: (object | undefined)[] = []
  private restored = false
  /** The cursor each device had, and for which actor and identity, to see that it does not go back. */
  private last: ({ actor: number; identity: number; cursor: number } | undefined)[] = []
  problems: string[] = []

  /** The first two devices are one identity's, the rest another's. */
  constructor(n: number) {
    this.devices = Array.from({ length: n }, (_, i) => new Device(i + 1, i < 2 ? 1 : 2))
    this.socks = this.devices.map(closed)
  }

  step(s: Step) {
    this.clock++
    switch (s.do) {
      case 'serverInsert': return this.actor.serverWrite({ ...s, kind: 'insert' })
      case 'serverSet': return this.actor.serverWrite({ ...s, kind: 'set' })
      case 'serverAdd': return this.actor.serverWrite({ ...s, kind: 'add' })
      case 'serverDelete': return this.actor.serverWrite({ ...s, kind: 'delete' })
      case 'trim': return this.actor.trim()
      case 'forget': return this.actor.forget()
      case 'actorBackup': {
        const { sockets: _, ...rest } = this.actor
        this.actorCopy = structuredClone(rest)
        return
      }
      case 'actorRestore': {
        if (!this.actorCopy) return
        // The epoch is raised first, outside the actor. The actor itself comes back as it was, id and all.
        this.epoch++
        Object.assign(this.actor, structuredClone(this.actorCopy), { sockets: new Map() })
        this.restored = true
        this.devices.forEach((_, d) => this.close(d))
        return
      }
      case 'handOn': {
        this.actor.wake(this.epoch)
        const { records, to } = this.actor.handOn()
        // A call may fail, or store everything and not say so.
        if (s.outcome !== 'lost') this.stream.push(...records)
        if (s.outcome === 'stored') this.actor.handedTo(to)
        return
      }
      case 'read': {
        if (this.stream.length === 0) return
        // Records are read in no order.
        const [r] = this.stream.splice(s.i % this.stream.length, 1)
        return this.reader.read(r!, () => {
          this.actor.wake(this.epoch)
          return this.actor
        })
      }
    }
    const dev = this.devices[s.d]!
    const sock = this.socks[s.d]!
    dev.clock = this.clock
    switch (s.do) {
      case 'insert': return dev.insert(s.table, s.key, s)
      case 'set': return dev.set(s.table, s.key, s.col, s.value, s.bad)
      case 'add': return dev.add(s.table, s.key, s.amount, s.bad)
      case 'delete': return dev.delete(s.table, s.key, s.bad)
      case 'want': return dev.want(s.part)
      case 'unwant': return dev.unwant(s.part)
      case 'letGo': return dev.letGo(s.part)
      case 'older': return sock.open ? dev.older(sock, s.part) : undefined
      case 'fetch': return sock.open ? dev.fetch(sock, s.key) : undefined
      case 'identity':
        if (dev.identity === s.identity) return
        this.close(s.d)
        dev.identity = s.identity
        return
      case 'backup':
        this.deviceCopies[s.d] = structuredClone({ ...dev })
        return
      case 'restore':
        if (!this.deviceCopies[s.d]) return
        this.close(s.d)
        Object.assign(dev, structuredClone(this.deviceCopies[s.d]), { caughtUp: false })
        this.restored = true
        this.last[s.d] = undefined
        return
      case 'connect':
        if (sock.open) return
        this.socks[s.d] = { ...closed(), open: true }
        return dev.connect(this.socks[s.d]!)
      case 'disconnect': return this.close(s.d)
      case 'push': return sock.open ? dev.push(sock) : undefined
      case 'actorReads': {
        const m = sock.open ? sock.up.shift() : undefined
        if (!m) return
        if (m.type === 'hello') {
          // The app's Worker tells the actor its epoch with every connection.
          this.actor.wake(this.epoch)
          this.actor.hello(sock, m)
        } else if (m.type === 'push') {
          sock.lastPush = m
          this.actor.push(dev.id, m)
        } else this.actor.ask(sock, m)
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
        dev.receive(m)
        // What the app was told is what the actor did.
        for (const [seq, verdict] of dev.told.slice(told)) {
          const did = this.actor.outcomes.get(`${dev.id}:${seq}`)
          if (verdict === 'removed' ? !this.restored : verdict !== did) this.problems.push(`device ${dev.id} was told ${verdict} of operation ${seq}; the actor did ${did}`)
        }
        return
      }
    }
  }

  private close(d: number) {
    const sock = this.socks[d]!
    if (!sock.open) return
    sock.open = false
    sock.up = []
    sock.down = []
    this.devices[d]!.disconnected()
  }

  /** Let every message through, every log empty out and every wanted partition be taken up. Throws if that never happens. */
  settle() {
    for (let round = 0; round < 60; round++) {
      let quiet = true
      this.devices.forEach((dev, d) => {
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
        const held = [...dev.wanted].every((p) => dev.ranges.get(p)?.some((r) => r.through === null))
        if (this.socks[d]!.up.length > 0 || dev.log.length > 0 || !dev.caughtUp || !held) quiet = false
      })
      if (quiet) break
      if (round === 59) throw new Error('the world does not settle')
    }
    this.step({ do: 'handOn', outcome: 'stored' })
    while (this.stream.length > 0) this.step({ do: 'read', i: 0 })
  }

  /** What a device should hold as confirmed: what the actor held for it at its cursor. */
  private expected(dev: Device): Db {
    const out = emptyDb()
    if (dev.cursor === null) return out
    const then = this.actor.history.get(dev.cursor)!
    const see = (r: { kept: number[] }) => !r.kept.includes(dev.heldAs)
    for (const [k, r] of then.t) if (see(r)) out.t.set(k, r)
    for (const [k, r] of then.m) if (see(r) && dev.holds(r.part!, r.arrival)) out.m.set(k, r)
    for (const [k, r] of then.c) if (see(r) && out.m.has(r.parent!.key)) out.c.set(k, r)
    return out
  }

  /** What must hold at every step. Returns what does not. */
  check(): string[] {
    const out = [...this.problems, ...this.actor.twice, ...this.actor.astray, ...this.actor.leaks]
    this.devices.forEach((dev, d) => {
      // A device that last spoke to another actor, or is restarting, holds what it held until the actor's rows arrive.
      if (dev.cursor === null || dev.actorId !== this.actor.id || this.actor.epoch !== this.epoch) return
      const want = this.expected(dev)
      for (const t of ['t', 'm', 'c'] as const) {
        if (show(want[t]) !== show(dev.confirmed[t])) out.push(`device ${dev.id} at ${dev.cursor}, table ${t}: actor had ${show(want[t])}, device holds ${show(dev.confirmed[t])}`)
      }
      // The cursor does not go back, for one actor and one identity.
      const was = this.last[d]
      if (was && was.actor === dev.actorId && was.identity === dev.heldAs && dev.cursor < was.cursor) out.push(`device ${dev.id}: the cursor went back from ${was.cursor} to ${dev.cursor}`)
      this.last[d] = { actor: dev.actorId, identity: dev.heldAs, cursor: dev.cursor }
    })
    return out
  }

  /** What must hold once settled. Returns what does not. */
  differences(): string[] {
    const out = this.check()
    for (const dev of this.devices) {
      if (dev.log.length > 0) out.push(`device ${dev.id}: ${dev.log.length} operations still in the log`)
      if (dev.cursor !== this.actor.version || dev.actorId !== this.actor.id || dev.heldAs !== dev.identity) out.push(`device ${dev.id} is not where the actor is`)
    }
    // A reader that has read everything handed on holds what the actor holds.
    if (this.reader.reached !== this.actor.version) out.push(`the reader is at ${this.reader.reached}, the actor at ${this.actor.version}`)
    for (const t of ['t', 'm', 'c'] as const) {
      if (show(this.reader.db[t]) !== show(this.actor.db[t])) out.push(`table ${t}: the actor has ${show(this.actor.db[t])}, the reader ${show(this.reader.db[t])}`)
    }
    return out
  }
}
