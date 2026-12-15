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
// there, sent in parts through a Worker that asks the actor first and
// reports to it after, stored once its parts are what its hash says,
// released and deleted (released, its id is free and its object only waits
// to be deleted); a part that lands late, twice, or on an upload that is
// gone, and a report that is late or lost; the actor stopped between the
// last part and storing; an upload storage has ended; a name in storage
// made anew at each upload, and deleted like a released one when it is given
// up; a reader told to wait, and told when the wait is over, whatever its
// connection does meanwhile; a delete that lands late or never; the actor
// restored to any moment of the restore period, also one of a history it had
// left, and a restore undone; a device that lies about a hash, sends other
// bytes, or names an attachment it was never shown.
//
// Not modelled: ranges of a read, a device's own store, a reset.

/** The longest the actor can be restored over. */
export const RESTORE = 5
/** How long an attachment no row references stays stored, or granted. */
export const IDLE = 1
/** How many parts every attachment here has. */
export const PARTS = 2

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
  /** An upload that is gone, or whose parts are wrong, is not begun again. */
  notAgain: false,
  /** The actor stopped after the last part does not go on when it is asked. */
  notResumed: false,
  /** Stored without comparing the parts with the hash. */
  unchecked: false,
  /** Storage completes whatever parts it has, and not the ones reported. */
  anyParts: false,
  /** A report is taken for the attachment, whichever upload it is of. */
  anyReport: false,
  /** A name given up is only aborted, and not deleted later. */
  forgetAbandoned: false,
  /** A row may reference an attachment whatever hash it says. */
  anyHash: false,
  /** A row may reference an attachment its writer was never shown. */
  referenceUnseen: false,
  /** Reading by id alone. */
  readById: false,
  /** Nobody is told that an attachment is stored. */
  untold: false,
  /** A device that connects does not ask again for what it waits for. */
  notAskedAgain: false,
  /** "Not yet" is believed though the device was told "stored" since it asked. */
  lateAnswer: false,
}

/** Object storage. Nothing here is set back when the actor is restored. */
export class Storage {
  objects = new Map<string, string>()
  /** Uploads begun and not completed, with the parts sent so far. */
  uploads = new Map<string, (number | null)[]>()
  /** Deletes the actor has asked for that have not arrived. */
  deletes: string[] = []

  begin(name: string) {
    this.uploads.set(name, Array(PARTS).fill(null))
  }

  /** A part, in place of one sent before under its number. Storage answers with a mark of what it took, or that there is no such upload. */
  put(name: string, part: number, content: number): number | 'gone' {
    const upload = this.uploads.get(name)
    if (!upload) return 'gone'
    upload[part] = content
    return content
  }

  /** Made whole of the parts named by their marks, or not at all. After it there is no upload to send parts to. */
  complete(name: string, parts: (number | null)[]): boolean {
    const upload = this.uploads.get(name)
    if (!upload || (!broken.anyParts && upload.some((p, i) => p !== parts[i]))) return false
    this.objects.set(name, hashOf(upload))
    this.uploads.delete(name)
    return true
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

/** The hash of an attachment is of its parts, so whoever has seen each part can say it. Here it is the parts themselves. */
export const hashOf = (parts: (number | null)[]) => parts.join('-')

export type Reference = { id: number; hash: string }
export type Registered = { state: 'granted' | 'stored'; hash: string; grantedTo: number; name: string; parts: (number | null)[]; at: number }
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
  /** Called when an attachment is stored, with the id. */
  readonly tell: (id: number) => void

  constructor(storage: Storage, tell: (id: number) => void) {
    this.storage = storage
    this.tell = tell
  }

  private begin(id: number) {
    const name = broken.nameById ? `id${id}` : `n${nextName++}`
    this.storage.begin(name)
    return { name, parts: Array<number | null>(PARTS).fill(null) }
  }

  /** A name the actor will not complete. What may be under it is deleted as a released object is. */
  private abandon(name: string, now: number) {
    this.storage.abort(name)
    if (!broken.forgetAbandoned) this.released.push({ name, at: now })
  }

  /** A device asks to upload. It is told which parts are still to send; none, where it is stored; or it is refused. */
  ask(identity: number, id: number, hash: string, now: number): number[] | 'refused' {
    const held = this.attachments.get(id)
    if (!held) {
      this.attachments.set(id, { state: 'granted', hash, grantedTo: identity, at: now, ...this.begin(id) })
    } else {
      if (held.grantedTo !== identity || held.hash !== hash) return 'refused'
      // Stopped after the last part: go on.
      if (held.state === 'granted' && !broken.notResumed) this.finish(id, held, now)
    }
    const { state, parts } = this.attachments.get(id)!
    return state === 'stored' ? [] : parts.flatMap((p, i) => (p === null ? [i] : []))
  }

  /** The Worker asks, before it passes a part on: under which name, if this identity may send it at all. */
  may(identity: number, id: number, part: number): string | null {
    const held = this.attachments.get(id)
    return held?.state === 'granted' && held.grantedTo === identity && held.parts[part] === null ? held.name : null
  }

  /** The Worker reports what storage answered. `stops`: the actor stops once it has noted the part. */
  took(id: number, name: string, part: number, answer: number | 'gone', now: number, stops = false) {
    const held = this.attachments.get(id)
    if (held?.state !== 'granted' || (held.name !== name && !broken.anyReport)) return
    if (answer === 'gone') return this.again(id, held, now)
    if (held.parts[part] !== null) return
    held.parts[part] = answer
    // An upload still going is not one that was left.
    held.at = now
    if (!stops) this.finish(id, held, now)
  }

  /** With every part there: compare them with the hash, and complete the upload. */
  private finish(id: number, held: Registered, now: number) {
    if (held.parts.includes(null)) return
    if (hashOf(held.parts) !== held.hash && !broken.unchecked) return this.again(id, held, now)
    if (!this.storage.complete(held.name, held.parts)) return this.again(id, held, now)
    Object.assign(held, { state: 'stored', at: now })
    this.tell(id)
  }

  /**
   * The upload cannot be completed: storage has ended it, its parts are
   * wrong, or it was completed before the actor stopped or was restored.
   * Whichever it was, it is begun anew.
   */
  private again(id: number, held: Registered, now: number) {
    if (broken.notAgain) return
    this.abandon(held.name, now)
    Object.assign(held, this.begin(id))
  }

  shown(identity: number, id: number) {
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

  /** Rule 2. Whose attachment it is, or whoever a row shows it to. */
  mayRead(identity: number, id: number) {
    return this.attachments.get(id)?.grantedTo === identity || this.shown(identity, id)
  }

  /** The name to read from, that the bytes are not there yet, or nothing. */
  read(identity: number, id: number): string | 'pending' | null {
    const held = this.attachments.get(id)
    if (!held) return null
    if (!broken.readById && !this.mayRead(identity, id)) return null
    return held.state === 'stored' ? held.name : 'pending'
  }

  /** What the actor does on its own, given the time and when it was last restored. */
  alarm(now: number, restoredAt: number) {
    for (const [id, held] of [...this.attachments]) {
      if (held.state === 'granted') {
        // A grant ends for good only once no row is waiting for the bytes.
        if (now - held.at > IDLE && (!this.referenced(id) || broken.expireReferenced)) {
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
  /** A part on its way: the Worker has asked the actor, and has the bytes. */
  | { do: 'send'; device: number; attachment: number; part: number; content?: number }
  /** A part reaches storage. */
  | { do: 'put'; which: number }
  /** What storage answered reaches the actor, or is lost with the Worker. */
  | { do: 'report'; which: number; lost?: boolean; stops?: boolean }
  /** Storage ends an upload that has been open too long. */
  | { do: 'end'; attachment: number }
  | { do: 'write'; device: number; key: string; attachment: number; visibleTo: number[]; hash?: boolean }
  | { do: 'delete'; key: string }
  /** A device asks for the bytes. `slow`: the answer is made now and arrives later. */
  | { do: 'read'; device: number; attachment: number; slow?: boolean }
  | { do: 'answer'; which: number }
  | { do: 'connect'; device: number }
  | { do: 'disconnect'; device: number }
  | { do: 'alarm' }
  | { do: 'land'; which: number; lost: boolean }
  | { do: 'restore'; back: number }

type Asked = { device: number; attachment: number; answer: string | 'pending' | null; told: boolean }

/** A world to run it in: three identities, each a device; a few attachments, each made by one of them. */
export class World {
  storage = new Storage()
  actor = new Actor(this.storage, (id) => this.tell(id))
  now = 0
  /** Kept by the control plane, outside the actor. */
  restoredAt = 0
  /** Every state the actor has been in, with when. What a restore chooses from. */
  history: { at: number; state: State }[] = [{ at: 0, state: this.actor.snapshot() }]
  /** Parts between a Worker and storage, under the name the actor gave when it was asked. */
  sending: { attachment: number; name: string; part: number; content: number }[] = []
  /** Storage's answers, between a Worker and the actor. */
  reports: { attachment: number; name: string; part: number; answer: number | 'gone' }[] = []
  /** Answers to a read, on their way to the device. */
  answers: Asked[] = []
  connected = new Set([0, 1, 2])
  /** The attachments each device shows as on their way. */
  waiting = new Map<number, Set<number>>([0, 1, 2].map((d) => [d, new Set()]))
  /** What each object held when its attachment was first stored. */
  first = new Map<string, string>()
  /** What a read gave, for the test to judge. */
  lastRead: { device: number; attachment: number; name: string | null; pending: boolean } | undefined
  /** A write that was taken from someone who could not have known the attachment. */
  unseen: string | undefined

  constructor() {
    resetNames()
  }

  /** The device that made an attachment, and its bytes. Both follow from its number. */
  static owner = (attachment: number) => attachment % 3
  static content = (attachment: number) => Array.from({ length: PARTS }, (_, part) => 100 * (part + 1) + attachment)
  static hash = (attachment: number) => hashOf(World.content(attachment))

  /** The actor says an attachment is stored, to each open socket whose identity may read it. Said once, and not kept. */
  private tell(id: number) {
    if (broken.untold) return
    for (const device of this.connected) {
      if (!this.actor.mayRead(device, id)) continue
      this.waiting.get(device)!.delete(id)
      for (const asked of this.answers) if (asked.device === device && asked.attachment === id) asked.told = true
    }
  }

  private ask(device: number, attachment: number, slow = false) {
    const answer = this.actor.read(device, attachment)
    this.lastRead = { device, attachment, name: answer === 'pending' ? null : answer, pending: answer === 'pending' }
    const asked = { device, attachment, answer, told: false }
    if (slow) this.answers.push(asked)
    else this.answered(asked)
  }

  private answered({ device, attachment, answer, told }: Asked) {
    // Told since it asked, the device asks again.
    if (told && !broken.lateAnswer) this.ask(device, attachment)
    else if (answer === 'pending') this.waiting.get(device)!.add(attachment)
    else this.waiting.get(device)!.delete(attachment)
  }

  step(s: Step) {
    this.lastRead = undefined
    switch (s.do) {
      case 'pass':
        this.now += s.time
        return
      case 'ask':
        this.actor.ask(s.device, s.attachment, s.liar ? 'lie' : World.hash(s.attachment), this.now)
        break
      case 'send': {
        const name = this.actor.may(s.device, s.attachment, s.part)
        if (name !== null) this.sending.push({ attachment: s.attachment, name, part: s.part, content: s.content ?? World.content(s.attachment)[s.part]! })
        return
      }
      case 'put': {
        const [sent] = this.sending.splice(s.which, 1)
        if (sent) this.reports.push({ ...sent, answer: this.storage.put(sent.name, sent.part, sent.content) })
        return
      }
      case 'report': {
        const [report] = this.reports.splice(s.which, 1)
        if (report && !s.lost) this.actor.took(report.attachment, report.name, report.part, report.answer, this.now, s.stops)
        break
      }
      case 'end': {
        const held = this.actor.attachments.get(s.attachment)
        if (held) this.storage.abort(held.name)
        return
      }
      case 'write': {
        const mayName = this.actor.attachments.get(s.attachment)?.grantedTo === s.device || this.actor.shown(s.device, s.attachment)
        const taken = this.actor.write(s.device, s.key, { id: s.attachment, hash: s.hash ? 'lie' : World.hash(s.attachment) }, s.visibleTo, this.now)
        if (taken && !mayName) this.unseen = `device ${s.device} referenced attachment ${s.attachment}, which it was neither granted nor shown`
        break
      }
      case 'delete':
        this.actor.delete(s.key, this.now)
        break
      case 'read':
        // Only a device that is online can ask.
        if (this.connected.has(s.device)) this.ask(s.device, s.attachment, s.slow)
        return
      case 'answer': {
        const [asked] = this.answers.splice(s.which, 1)
        if (asked && this.connected.has(asked.device)) this.answered(asked)
        return
      }
      case 'connect':
        if (this.connected.has(s.device)) return
        this.connected.add(s.device)
        if (!broken.notAskedAgain) for (const id of [...this.waiting.get(s.device)!]) this.ask(s.device, id)
        return
      case 'disconnect':
        this.disconnect(s.device)
        return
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
        // A restore closes every socket.
        for (const device of [0, 1, 2]) this.disconnect(device)
        break
      }
    }
    // A device waits for an attachment, or for an answer about one, only while it may read it.
    for (const [device, ids] of this.waiting) for (const id of ids) if (!this.actor.mayRead(device, id)) ids.delete(id)
    this.answers = this.answers.filter((a) => a.answer === null || this.actor.mayRead(a.device, a.attachment))
    for (const [, held] of this.actor.attachments)
      if (held.state === 'stored' && !this.first.has(held.name) && this.storage.objects.has(held.name)) this.first.set(held.name, this.storage.objects.get(held.name)!)
    this.history.push({ at: this.now, state: this.actor.snapshot() })
  }

  /** The socket is gone, and what was being asked with it. What was asked is still wanted. */
  private disconnect(device: number) {
    this.connected.delete(device)
    for (const asked of this.answers) if (asked.device === device) this.waiting.get(device)!.add(asked.attachment)
    this.answers = this.answers.filter((a) => a.device !== device)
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
      else if (bytes !== held.hash) wrong.push(`attachment ${id} is stored with bytes that are not what its hash says`)
      else if (this.first.has(held.name) && bytes !== this.first.get(held.name)) wrong.push(`attachment ${id}'s bytes changed after it was stored`)
    }
    for (const device of this.connected)
      for (const id of this.waiting.get(device)!)
        if (attachments.get(id)?.state === 'stored' && this.actor.mayRead(device, id)) wrong.push(`device ${device} is connected and waits for attachment ${id}, which is stored`)
    const read = this.lastRead
    if (read && (read.name != null || read.pending)) {
      const held = attachments.get(read.attachment)
      if (!this.actor.shown(read.device, read.attachment) && held?.grantedTo !== read.device) wrong.push(`device ${read.device} was told of attachment ${read.attachment}, which no row shows it`)
      if (read.name != null && !this.storage.objects.has(read.name)) wrong.push(`a read of attachment ${read.attachment} was answered with bytes that are gone`)
    }
    return wrong
  }
}
