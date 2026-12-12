// A world to run the model in: an actor, some devices, a socket for each,
// and steps that fast-check chooses the order of.

import { Actor, Device, show, type Col, type Socket } from './model.ts'

export type Step =
  | { do: 'insert'; d: number; key: string; a: number; b: number; n: number }
  | { do: 'set'; d: number; key: string; col: Col; value: number }
  | { do: 'add'; d: number; key: string; amount: number }
  | { do: 'delete'; d: number; key: string }
  | { do: 'connect'; d: number }
  | { do: 'disconnect'; d: number }
  | { do: 'push'; d: number }
  | { do: 'actorReads'; d: number }
  | { do: 'deviceReads'; d: number }
  | { do: 'serverInsert'; key: string; a: number; b: number; n: number }
  | { do: 'serverSet'; key: string; col: Col; value: number }
  | { do: 'serverAdd'; key: string; amount: number }
  | { do: 'serverDelete'; key: string }
  | { do: 'trim' }
  | { do: 'forget' }

export class World {
  actor = new Actor()
  devices: Device[]
  socks: Socket[]

  constructor(n: number) {
    this.devices = Array.from({ length: n }, (_, i) => new Device(i + 1))
    this.socks = this.devices.map(() => ({ open: false, welcomed: false, up: [], down: [] }))
  }

  step(s: Step) {
    if (s.do === 'serverInsert') return this.actor.serverWrite({ kind: 'insert', key: s.key, a: s.a, b: s.b, n: s.n })
    if (s.do === 'serverSet') return this.actor.serverWrite({ kind: 'set', key: s.key, col: s.col, value: s.value })
    if (s.do === 'serverAdd') return this.actor.serverWrite({ kind: 'add', key: s.key, amount: s.amount })
    if (s.do === 'serverDelete') return this.actor.serverWrite({ kind: 'delete', key: s.key })
    if (s.do === 'trim') return this.actor.trim()
    if (s.do === 'forget') return this.actor.forget()
    const dev = this.devices[s.d]!
    const sock = this.socks[s.d]!
    switch (s.do) {
      case 'insert': return dev.insert(s.key, s.a, s.b, s.n)
      case 'set': return dev.set(s.key, s.col, s.value)
      case 'add': return dev.add(s.key, s.amount)
      case 'delete': return dev.delete(s.key)
      case 'connect':
        if (sock.open) return
        this.socks[s.d] = { open: true, welcomed: false, up: [], down: [] }
        return dev.connect(this.socks[s.d]!)
      case 'disconnect': return this.close(s.d)
      case 'push':
        if (sock.open) dev.push(sock)
        return
      case 'actorReads': {
        const m = sock.open ? sock.up.shift() : undefined
        if (!m) return
        if (m.type === 'hello') this.actor.hello(sock, m)
        else this.actor.push(dev.id, m)
        return
      }
      case 'deviceReads': {
        const m = sock.open ? sock.down.shift() : undefined
        if (m) dev.receive(m)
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

  /** Let every message through and every log empty out. Throws if that never happens. */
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
          if (!sock.open || (sock.up.length === 0 && sock.down.length === 0)) break
          this.step({ do: 'actorReads', d })
          this.step({ do: 'deviceReads', d })
          quiet = false
        }
        this.step({ do: 'push', d })
        if (this.socks[d]!.up.length > 0 || dev.log.length > 0 || !dev.caughtUp) quiet = false
      })
      if (quiet) return
    }
    throw new Error('the world does not settle')
  }

  /** What must hold at every step. Returns what does not. */
  check(): string[] {
    const out: string[] = []
    for (const dev of this.devices) {
      // The confirmed state is the actor's, as of the device's cursor.
      const want = dev.cursor === null ? show(new Map()) : this.actor.history.get(dev.cursor)
      const have = show(dev.confirmed)
      if (want !== have) out.push(`device ${dev.id} at ${dev.cursor}: actor had ${want}, device holds ${have}`)
    }
    if (new Set(this.actor.applied).size !== this.actor.applied.length) out.push('a batch was applied twice')
    out.push(...this.actor.astray)
    return out
  }

  /** What must hold once settled. Returns what does not. */
  differences(): string[] {
    const out = this.check()
    const want = show(this.actor.rows)
    for (const dev of this.devices) {
      if (dev.log.length > 0) out.push(`device ${dev.id}: ${dev.log.length} operations still in the log`)
      const have = show(dev.visible())
      if (want !== have) out.push(`device ${dev.id}: actor ${want}, the app sees ${have}`)
    }
    return out
  }
}
