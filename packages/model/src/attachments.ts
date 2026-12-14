// Attachments as a small program of their own: one actor's table of
// attachments, the rows that reference them, object storage beside it, and
// time. It follows "Attachments"
// (website/content/docs/architecture/(synchronization)/attachments.mdx).
//
// It stands apart from the model of sync (model.ts). What it has of sync is
// a row with one reference column and a visibility, written and deleted on
// the actor in one step; outboxes, batches and generations are not here.
//
// Modelled: an attachment granted, referenced by rows before its bytes are
// there, uploaded, stored, released and deleted (released, its id is free
// and its object only waits to be deleted); a grant that ends and is made
// again while a row still references the attachment; a name in storage made
// anew at each grant, and deleted like a released one when it is given up; a signed URL used again, late
// and by anyone who holds it; a delete that lands late or never; the actor
// restored to any moment of the restore period, also one of a history it
// had left, and a restore undone; a device that lies about a hash or names
// an attachment it was never shown.
//
// Not modelled: parts (an upload is one part), the hash of what was sent
// being checked by storage or by the actor, a device's own store, a reset.

/** The longest the actor can be restored over. */
export const RESTORE = 5
/** How long an attachment no row references stays stored. */
export const IDLE = 1
/** How long a grant's URLs last. */
export const URL = 2

/** Ways the rules can be broken on purpose, to see that the tests notice. */
export const broken = {
  /** Rule 3 counted from the release alone, and not from a restore. */
  forgetRestore: false,
  /** An object named by its attachment id, so a name is written more than once. */
  nameById: false,
  /** A row may reference an attachment the actor does not have. */
  referenceUnregistered: false,
  /** A grant ends whether or not a row references the attachment. */
  expireReferenced: false,
  /** A grant that has ended is answered with its old URLs. */
  noRenewal: false,
  /** A name given up is only aborted, and not deleted later. */
  forgetAbandoned: false,
  /** A row may reference an attachment whatever hash it says. */
  anyHash: false,
  /** A row may reference an attachment its writer was never shown. */
  referenceUnseen: false,
  /** Reading by id alone. */
  readById: false,
  /** A plain signed PUT: the URL writes the object for as long as it lasts. */
  plainPut: false,
}

/** Object storage. Nothing here is set back when the actor is restored. */
export class Storage {
  objects = new Map<string, number>()
  /** Uploads begun and not completed, with the part sent so far. */
  uploads = new Map<string, number | null>()
  /** Deletes the actor has asked for that have not arrived. */
  deletes: string[] = []

  begin(name: string) {
    this.uploads.set(name, null)
  }

  /** A part sent to a signed URL. The URL says how long it may be used. */
  put(name: string, content: number, now: number, until: number) {
    if (now > until) return
    if (this.uploads.has(name)) this.uploads.set(name, content)
    else if (broken.plainPut && this.objects.has(name)) this.objects.set(name, content)
  }

  /** Only the actor completes. An upload completed is no longer there to send parts to. */
  complete(name: string) {
    const sent = this.uploads.get(name)
    if (sent == null) return
    this.objects.set(name, sent)
    this.uploads.delete(name)
  }

  abort(name: string) {
    this.uploads.delete(name)
  }

  /** One delete arrives, or is lost with the actor that asked for it. */
  land(i: number, lost: boolean) {
    const [name] = this.deletes.splice(i, 1)
    if (name !== undefined && !lost) this.objects.delete(name)
  }
}

export type Reference = { id: number; hash: number }
export type Registered = { state: 'granted' | 'stored'; hash: number; grantedTo: number; name: string; at: number; until: number }
/** An object no attachment names any more, and since when. It is never named again. */
export type Released = { name: string; at: number }
export type Row = { reference: Reference; visibleTo: number[] }
type State = { attachments: Map<number, Registered>; released: Released[]; rows: Map<string, Row> }

/** Names in storage are random: they do not repeat, whatever the actor is restored to. */
let nextName = 0
export const resetNames = () => (nextName = 0)

export class Actor {
  attachments = new Map<number, Registered>()
  released: Released[] = []
  rows = new Map<string, Row>()

  readonly storage: Storage

  constructor(storage: Storage) {
    this.storage = storage
  }

  private name(id: number) {
    const name = broken.nameById ? `id${id}` : `n${nextName++}`
    this.storage.begin(name)
    return name
  }

  /** A name the actor will not complete. What may be under it is deleted as a released object is. */
  private abandon(name: string, now: number) {
    this.storage.abort(name)
    if (!broken.forgetAbandoned) this.released.push({ name, at: now })
  }

  /** A device asks to upload. Answered with a URL, or with nothing where there is nothing to send. */
  ask(identity: number, id: number, hash: number, now: number): { name: string; until: number } | null {
    const held = this.attachments.get(id)
    if (!held) {
      const name = this.name(id)
      this.attachments.set(id, { state: 'granted', hash, grantedTo: identity, name, at: now, until: now + URL })
      return { name, until: now + URL }
    }
    if (held.grantedTo !== identity || held.hash !== hash || held.state !== 'granted') return null
    if (now > held.until && !broken.noRenewal) {
      // The grant has ended and the attachment is still wanted: a new grant, under a new name.
      this.abandon(held.name, now)
      Object.assign(held, { name: this.name(id), until: now + URL })
    }
    // The URLs given again are the grant's: they end when it does.
    return { name: held.name, until: held.until }
  }

  /** The device says it has sent the bytes. */
  done(id: number, now: number) {
    const held = this.attachments.get(id)
    if (held?.state !== 'granted') return
    this.storage.complete(held.name)
    if (this.storage.objects.has(held.name)) Object.assign(held, { state: 'stored', at: now })
  }

  private shown(identity: number, id: number) {
    return [...this.rows.values()].some((r) => r.reference.id === id && r.visibleTo.includes(identity))
  }

  private referenced(id: number) {
    return [...this.rows.values()].some((r) => r.reference.id === id)
  }

  /** Rule 1. A row references an attachment the actor has, stored or not yet, that its writer was granted or shown. */
  write(identity: number, key: string, reference: Reference, visibleTo: number[], now: number): boolean {
    const held = this.attachments.get(reference.id)
    if (!held) {
      if (!broken.referenceUnregistered) return false
    } else {
      if (held.hash !== reference.hash && !broken.anyHash) return false
      if (held.grantedTo !== identity && !this.shown(identity, reference.id) && !broken.referenceUnseen) return false
    }
    const before = this.rows.get(key)?.reference.id
    this.rows.set(key, { reference, visibleTo: [...new Set([identity, ...visibleTo])] })
    if (before !== undefined && before !== reference.id) this.idle(before, now)
    return true
  }

  delete(key: string, now: number) {
    const row = this.rows.get(key)
    if (!row) return
    this.rows.delete(key)
    this.idle(row.reference.id, now)
  }

  /** An attachment that has just lost a reference is counted from now, if it was its last. */
  private idle(id: number, now: number) {
    const held = this.attachments.get(id)
    if (held && !this.referenced(id)) held.at = now
  }

  /** Rule 2. The name to read from, that the bytes are not there yet, or nothing. */
  read(identity: number, id: number): string | 'pending' | null {
    const held = this.attachments.get(id)
    if (!held) return null
    if (!broken.readById && held.grantedTo !== identity && !this.shown(identity, id)) return null
    return held.state === 'stored' ? held.name : 'pending'
  }

  /** What the actor does on its own, given the time and when it was last restored. */
  alarm(now: number, restoredAt: number) {
    for (const [id, held] of [...this.attachments]) {
      if (held.state === 'granted') {
        // A grant ends for good only once no row is waiting for the bytes.
        if (now > held.until && (!this.referenced(id) || broken.expireReferenced)) {
          this.abandon(held.name, now)
          this.attachments.delete(id)
        }
      } else if (held.state === 'stored' && !this.referenced(id) && now - held.at > IDLE) {
        // Released: the id is free, and the object waits under its name. There is no way back.
        this.attachments.delete(id)
        this.released.push({ name: held.name, at: now })
      }
    }
    // Rule 3. The entry first, in a transaction; the object afterwards.
    const due = (r: Released) => now - Math.max(r.at, broken.forgetRestore ? 0 : restoredAt) > RESTORE
    this.storage.deletes.push(...this.released.filter(due).map((r) => r.name))
    this.released = this.released.filter((r) => !due(r))
  }

  snapshot(): State {
    return structuredClone({ attachments: this.attachments, released: this.released, rows: this.rows })
  }

  restore(to: State) {
    const copy = structuredClone(to)
    this.attachments = copy.attachments
    this.released = copy.released
    this.rows = copy.rows
  }
}

export type Step =
  | { do: 'pass'; time: number }
  | { do: 'ask'; device: number; attachment: number; liar?: boolean }
  | { do: 'send'; attachment: number; content?: number }
  | { do: 'done'; attachment: number }
  | { do: 'write'; device: number; key: string; attachment: number; visibleTo: number[]; hash?: number }
  | { do: 'delete'; key: string }
  | { do: 'read'; device: number; attachment: number }
  | { do: 'alarm' }
  | { do: 'land'; which: number; lost: boolean }
  | { do: 'restore'; back: number }

/** A world to run it in: three identities, each a device; a few attachments, each made by one of them. */
export class World {
  storage = new Storage()
  actor = new Actor(this.storage)
  now = 0
  /** Kept by the control plane, outside the actor. */
  restoredAt = 0
  /** Every state the actor has been in, with when. What a restore chooses from. */
  history: { at: number; state: State }[] = [{ at: 0, state: this.actor.snapshot() }]
  /** The URLs handed out, by attachment. Whoever has one may use it until it ends. */
  urls = new Map<number, { name: string; until: number }[]>()
  /** What each object held when its attachment was first stored. */
  first = new Map<string, number>()
  /** What a read gave, for the test to judge. */
  lastRead: { device: number; attachment: number; name: string | null; pending: boolean } | undefined
  /** A write that was taken from someone who could not have known the attachment. */
  unseen: string | undefined

  constructor() {
    resetNames()
  }

  /** The device that made an attachment, and its bytes. Both follow from its number. */
  static owner = (attachment: number) => attachment % 3
  static content = (attachment: number) => 100 + attachment

  step(s: Step) {
    this.lastRead = undefined
    switch (s.do) {
      case 'pass':
        this.now += s.time
        return
      case 'ask': {
        const url = this.actor.ask(s.device, s.attachment, s.liar ? 999 : World.content(s.attachment), this.now)
        if (url) this.urls.set(s.attachment, [...(this.urls.get(s.attachment) ?? []), url])
        break
      }
      case 'send':
        for (const url of this.urls.get(s.attachment) ?? []) this.storage.put(url.name, s.content ?? World.content(s.attachment), this.now, url.until)
        return
      case 'done':
        this.actor.done(s.attachment, this.now)
        break
      case 'write': {
        const mayName = this.actor.attachments.get(s.attachment)?.grantedTo === s.device || [...this.actor.rows.values()].some((r) => r.reference.id === s.attachment && r.visibleTo.includes(s.device))
        const taken = this.actor.write(s.device, s.key, { id: s.attachment, hash: s.hash ?? World.content(s.attachment) }, s.visibleTo, this.now)
        if (taken && !mayName) this.unseen = `device ${s.device} referenced attachment ${s.attachment}, which it was neither granted nor shown`
        break
      }
      case 'delete':
        this.actor.delete(s.key, this.now)
        break
      case 'read': {
        const answer = this.actor.read(s.device, s.attachment)
        this.lastRead = { device: s.device, attachment: s.attachment, name: answer === 'pending' ? null : answer, pending: answer === 'pending' }
        return
      }
      case 'alarm':
        this.actor.alarm(this.now, this.restoredAt)
        break
      case 'land':
        this.storage.land(s.which, s.lost)
        return
      case 'restore': {
        // Any moment of the restore period: the state the actor was in then.
        const from = this.now - RESTORE
        const last = this.history.findLastIndex((h) => h.at <= from)
        const moments = this.history.slice(Math.max(last, 0))
        this.actor.restore(moments[s.back % moments.length]!.state)
        this.restoredAt = this.now
        break
      }
    }
    for (const [, held] of this.actor.attachments)
      if (held.state === 'stored' && !this.first.has(held.name) && this.storage.objects.has(held.name)) this.first.set(held.name, this.storage.objects.get(held.name)!)
    this.history.push({ at: this.now, state: this.actor.snapshot() })
  }

  /** What must hold after every step. */
  check(): string[] {
    const wrong: string[] = this.unseen ? [this.unseen] : []
    const { attachments, rows } = this.actor
    for (const [key, row] of rows) {
      const held = attachments.get(row.reference.id)
      if (!held) wrong.push(`row ${key} references attachment ${row.reference.id}, which is not there`)
      else if (held.hash !== row.reference.hash) wrong.push(`row ${key} says hash ${row.reference.hash} of an attachment registered with ${held.hash}`)
    }
    for (const [id, held] of attachments) {
      if (held.state === 'granted') continue
      const bytes = this.storage.objects.get(held.name)
      if (bytes === undefined) wrong.push(`attachment ${id} is stored and its bytes are gone`)
      else if (this.first.has(held.name) && bytes !== this.first.get(held.name)) wrong.push(`attachment ${id}'s bytes changed after it was stored`)
    }
    const read = this.lastRead
    if (read && (read.name != null || read.pending)) {
      const held = attachments.get(read.attachment)
      const shown = [...rows.values()].some((r) => r.reference.id === read.attachment && r.visibleTo.includes(read.device))
      if (!shown && held?.grantedTo !== read.device) wrong.push(`device ${read.device} was told of attachment ${read.attachment}, which no row shows it`)
      if (read.name != null && !this.storage.objects.has(read.name)) wrong.push(`a read of attachment ${read.attachment} was answered with bytes that are gone`)
    }
    return wrong
  }
}
