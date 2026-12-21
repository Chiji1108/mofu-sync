import { defineExtension, type ExtensionWrite } from '@mofu-sync/definition/schema'

/** The server creates and allocates stock. A client consumes or returns
 * its own rights. Only the server may replenish consumed units. */
export const escrow = defineExtension({
  id: 'mofu.escrow',
  version: 1,
  storage: 'operations',
  type: 'Escrow',
  root: true,
  typescript: '@mofu-sync/escrow',
  swift: 'MofuEscrow',
  kotlin: 'dev.mofusync.escrow',
  artifact: 'dev.mofusync:mofu-escrow',
  rust: 'mofu-escrow',
})

export class InsufficientRights extends Error {
  readonly available: number
  constructor(available: number) {
    super('Only ' + available + ' units are allocated to this installation')
    this.available = available
  }
}

type Ledger = Readonly<Record<string, string>>
type Event = [kind: 'grant' | 'spend' | 'release' | 'refill', installation: string, offset: string, units: string]
type Allocation = { granted: number; used: number; intervals: [number, number][] }

function check(ok: unknown): asserts ok {
  if (!ok) throw new RangeError('Invalid escrow operation or conflicting request id')
}
function id(value: string) {
  check(typeof value === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(value))
  return value
}
function units(n: number, min = 0) {
  check(Number.isSafeInteger(n) && n >= min)
  return n
}
function decimal(s: string, min = 0) {
  check(typeof s === 'string' && String(Number(s)) === s && /^\d+$/.test(s))
  return units(Number(s), min)
}
function event(raw: string): Event {
  const parts: unknown = JSON.parse(raw)
  check(Array.isArray(parts) && parts.length === 4 && parts.every((p) => typeof p === 'string'))
  return parts as Event
}
function read(ledger: Ledger) {
  check(ledger && typeof ledger === 'object' && !Array.isArray(ledger))
  const capacity = decimal(ledger.capacity!)
  const accounts = new Map<string, Allocation>()
  let allocated = 0,
    spent = 0,
    returned = 0,
    restocked = 0
  for (const [key, raw] of Object.entries(ledger)) {
    if (key === 'capacity') continue
    check(key.startsWith('op:') && typeof raw === 'string')
    id(key.slice(3))
    const [kind, device, cursor, count] = event(raw)
    const offset = decimal(cursor),
      amount = decimal(count, 1)
    if (kind === 'refill') {
      check(!device && offset === 0)
      restocked = units(restocked + amount)
      continue
    }
    id(device)
    let account = accounts.get(device)
    if (!account) {
      account = { granted: 0, used: 0, intervals: [] }
      accounts.set(device, account)
    }
    if (kind === 'grant') {
      check(offset === 0)
      account.granted = units(account.granted + amount)
      allocated = units(allocated + amount)
    } else {
      check(kind === 'spend' || kind === 'release')
      account.intervals.push([offset, amount])
      if (kind === 'spend') spent = units(spent + amount)
      else returned = units(returned + amount)
    }
  }
  for (const account of accounts.values()) {
    for (const [offset, amount] of account.intervals.sort(([a], [b]) => a - b)) {
      // Reusing an old database cannot reopen an already consumed interval.
      check(offset === account.used)
      account.used = units(offset + amount)
    }
    check(account.used <= account.granted)
  }
  check(restocked <= spent)
  const remaining = units(capacity - (spent - restocked))
  const unallocated = units(remaining - (allocated - spent - returned))
  return { capacity, remaining, unallocated, accounts }
}

/** A bounded counter. All methods return a new immutable value. Pass a
 * stable business request id when retrying the same logical operation. */
export class Escrow {
  private readonly ledger: Ledger
  private readonly state: ReturnType<typeof read>
  private constructor(ledger: Ledger) {
    this.ledger = Object.freeze(ledger)
    this.state = read(ledger)
  }
  static create(capacity: number) {
    return new Escrow({ capacity: String(units(capacity)) })
  }
  static decode(text: string) {
    return new Escrow(JSON.parse(text))
  }
  static encode(value: Escrow) {
    check(value instanceof Escrow)
    return JSON.stringify(value.ledger)
  }
  static validate({ installation, change, before, after }: ExtensionWrite) {
    check(change === 'update' && before && after)
    const was = Escrow.decode(before).ledger
    const now = Escrow.decode(after).ledger
    for (const [key, v] of Object.entries(was)) check(now[key] === v)
    for (const [key, v] of Object.entries(now)) {
      if (Object.hasOwn(was, key)) continue
      const [kind, device] = event(v)
      check((kind === 'spend' || kind === 'release') && device === installation)
    }
  }

  get capacity() {
    return this.state.capacity
  }
  /** Last known total. Only available(installation) is safe to spend offline. */
  get remaining() {
    return this.state.remaining
  }
  get unallocated() {
    return this.state.unallocated
  }
  available(installation: string) {
    const a = this.state.accounts.get(id(installation))
    return a ? a.granted - a.used : 0
  }

  private apply(kind: Event[0], device: string, amount: number, request: string) {
    const key = 'op:' + id(request)
    units(amount, 1)
    if (kind !== 'refill') id(device)
    const old = this.ledger[key]
    if (old !== undefined) {
      const [what, where, , n] = event(old)
      check(what === kind && where === device && n === String(amount))
      return this
    }
    const using = kind === 'spend' || kind === 'release'
    if (using && this.available(device) < amount) throw new InsufficientRights(this.available(device))
    const offset = using ? this.state.accounts.get(device)!.used : 0
    const op: Event = [kind, device, String(offset), String(amount)]
    return new Escrow({ ...this.ledger, [key]: JSON.stringify(op) })
  }
  /** Server only. Do not issue a grant offline. */
  grant(installation: string, amount: number, request: string) {
    return this.apply('grant', installation, amount, request)
  }
  /** Server only. Cannot raise remaining above the original capacity. */
  replenish(amount: number, request: string) {
    return this.apply('refill', '', amount, request)
  }
  spend(installation: string, amount: number, request: string) {
    return this.apply('spend', installation, amount, request)
  }
  release(installation: string, amount: number, request: string) {
    return this.apply('release', installation, amount, request)
  }
}
