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
// there, sent in parts through a Worker that asks the actor first, completed
// by the actor from the marks its device kept of the parts, released and
// deleted (released, its id is free and its object only waits to be deleted);
// a part that lands late, twice, or on an upload that is gone, and an answer
// that is late or lost; the actor stopped between completing an upload and
// keeping that it did; an upload storage has ended; a name in storage made
// anew at each upload, and deleted like a released one when it is given up; a
// reader told to wait, and told when the wait is over, whatever its
// connection does meanwhile; a delete that lands late or never; the actor
// restored to any moment of the restore period, also one of a history it had
// left, and a restore undone; a device that lies about a size, sends other
// bytes, leaves parts out, or names an attachment it was never shown.
//
// Not modelled: that the bytes are the ones the device meant (nothing checks
// it), ranges of a read, a device's own store, a reset.

/** The longest the actor can be restored over. */
export const RESTORE = 5
/** How long an attachment no row references stays stored, or granted. */
export const IDLE = 1
/** How many parts every attachment here has. A size here is a number of parts. */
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
  /** An upload that is gone is not begun again. */
  notAgain: false,
  /** An upload that is gone is begun again without looking whether it was completed. */
  notLooked: false,
  /** Stored without comparing what storage has with the size. */
  unchecked: false,
  /** Storage takes parts for an upload that is complete. */
  stillOpen: false,
  /** That an upload is gone is believed of the attachment, whichever upload it was. */
  anyUpload: false,
  /** A name given up is only aborted, and not deleted later. */
  forgetAbandoned: false,
  /** A row may reference an attachment whatever size it says. */
  anySize: false,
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
  /** What each object is made of, in order. */
  objects = new Map<string, number[]>()
  /** Uploads begun and not completed, with the parts sent so far. */
  uploads = new Map<string, Map<number, number>>()
  /** Deletes the actor has asked for that have not arrived. */
  deletes: string[] = []

  begin(name: string) {
    this.uploads.set(name, new Map())
  }

  /** A part, in place of one sent before under its number. Storage answers with a mark of what it took (the same for the same bytes), or that there is no such upload. */
  put(name: string, part: number, content: number): number | 'gone' {
    const upload = this.uploads.get(name)
    if (!upload) {
      if (broken.stillOpen && this.objects.has(name)) this.objects.get(name)![part] = content
      return 'gone'
    }
    upload.set(part, content)
    return content
  }

  /** Made whole of the parts named by their marks, or not at all. After it there is no upload to send parts to. */
  complete(name: string, marks: number[]): boolean {
    const upload = this.uploads.get(name)
    if (!upload || marks.some((mark, part) => upload.get(part) !== mark)) return false
    this.objects.set(name, [...marks])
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

export type Reference = { id: number; size: number }
export type Registered = { state: 'granted' | 'stored'; size: number; grantedTo: number; name: string; at: number }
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
    return { name }
  }

  /** A name the actor will not complete. What may be under it is deleted as a released object is. */
  private abandon(name: string, now: number) {
    this.storage.abort(name)
    if (!broken.forgetAbandoned) this.released.push({ name, at: now })
  }

  /** A device asks to upload. It is told which upload to send to, or that the attachment is stored, or it is refused. */
  ask(identity: number, id: number, size: number, now: number): { upload: string } | 'stored' | 'taken' {
    const held = this.attachments.get(id)
    if (!held) this.attachments.set(id, { state: 'granted', size, grantedTo: identity, at: now, ...this.begin(id) })
    else if (held.grantedTo !== identity || held.size !== size) return 'taken'
    const { state, name } = this.attachments.get(id)!
    return state === 'stored' ? 'stored' : { upload: name }
  }

  /** What a device sends is for the upload its attachment has now, and from the one it was granted to. Otherwise, what it is answered. */
  private open(identity: number, id: number, upload: string): Registered | 404 | 409 {
    const held = this.attachments.get(id)
    if (held?.grantedTo !== identity) return 404
    return held.state === 'granted' && held.name === upload ? held : 409
  }

  /** The Worker asks, before it passes a part on. An upload still going is not one that was left. */
  may(identity: number, id: number, upload: string, now: number): true | 404 | 409 {
    const held = this.open(identity, id, upload)
    if (typeof held === 'number') return held
    held.at = now
    return true
  }

  /** The device has a mark for every part. `stops`: the actor stops as soon as storage has answered, and answers nothing. */
  complete(identity: number, id: number, upload: string, marks: number[], now: number, stops = false): 204 | 400 | 404 | 409 | undefined {
    const held = this.open(identity, id, upload)
    if (typeof held === 'number') return held
    if (marks.length !== held.size && !broken.unchecked) return 400
    if (!this.storage.complete(upload, marks)) this.gone(id, upload, now)
    else if (stops) return undefined
    else this.keep(id, held, now)
    return held.state === 'stored' ? 204 : 409
  }

  /**
   * Storage has no such upload, or will not complete it. Either it was
   * completed before the actor stopped or was restored, and the object is
   * there; or it is begun anew.
   */
  gone(id: number, upload: string, now: number) {
    const held = this.attachments.get(id)
    if (held?.state !== 'granted' || (held.name !== upload && !broken.anyUpload)) return
    if (this.storage.objects.get(held.name)?.length === held.size && !broken.notLooked) return this.keep(id, held, now)
    if (broken.notAgain) return
    this.abandon(held.name, now)
    Object.assign(held, this.begin(id))
  }

  private keep(id: number, held: Registered, now: number) {
    Object.assign(held, { state: 'stored', at: now })
    this.tell(id)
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
      if (held.size !== reference.size && !broken.anySize) return false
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
  /** `size` is what the device says, where that is not how long the file is. */
  | { do: 'ask'; device: number; attachment: number; size?: number }
  /** A part on its way: the Worker has asked the actor, and has the bytes. */
  | { do: 'send'; device: number; attachment: number; part: number; content?: number }
  /** A part reaches storage. */
  | { do: 'put'; which: number }
  /** What storage answered reaches the device, and the actor where the upload is gone; or is lost with the Worker. */
  | { do: 'report'; which: number; lost?: boolean }
  /** A device gives the marks it has, in order. It waits until it has them all, unless it is `early`. */
  | { do: 'complete'; device: number; attachment: number; early?: boolean; stops?: boolean }
  /** Storage ends an upload that has been open too long. */
  | { do: 'end'; attachment: number }
  | { do: 'write'; device: number; key: string; attachment: number; visibleTo: number[]; size?: number }
  | { do: 'delete'; key: string }
  /** A device asks for the bytes. `slow`: the answer is made now and arrives later. */
  | { do: 'read'; device: number; attachment: number; slow?: boolean }
  | { do: 'answer'; which: number }
  | { do: 'connect'; device: number }
  | { do: 'disconnect'; device: number }
  | { do: 'alarm' }
  | { do: 'land'; which: number; lost: boolean }
  /** The actor is as it was so many steps before, at most as many as the restore period holds. */
  | { do: 'restore'; back: number }

/** What a device was answered, or told on its socket. `step` counts from 0. */
export type Said = { step: number; to: number; attachment: number; said: number | string }

type Asked = { device: number; attachment: number; answer: string | 'pending' | null; told: boolean }

/** A world to run it in: three identities, each a device; a few attachments, each made by one of them. */
export class World {
  storage = new Storage()
  actor = new Actor(this.storage, (id) => this.tell(id))
  now = 0
  /** Kept outside the actor. Version 1 has no restore, and no such place. */
  restoredAt = 0
  /** The state the actor was in at first and after each step, with when. What a restore chooses from. */
  history: { at: number; state: State }[] = [{ at: 0, state: this.actor.snapshot() }]
  steps: Step[] = []
  /** Everything the devices were answered and told, in order. */
  said: Said[] = []
  /** What each attachment's device keeps of its upload: which one it is, and the marks of the parts. */
  kept = new Map<number, { upload: string; size: number; marks: (number | undefined)[] }>()
  /** Parts between a Worker and storage. */
  sending: { device: number; attachment: number; upload: string; part: number; content: number }[] = []
  /** Storage's answers, on their way back. */
  reports: { device: number; attachment: number; upload: string; part: number; answer: number | 'gone' }[] = []
  /** Answers to a read, on their way to the device. */
  answers: Asked[] = []
  connected = new Set([0, 1, 2])
  /** The attachments each device shows as on their way. */
  waiting = new Map<number, Set<number>>([0, 1, 2].map((d) => [d, new Set()]))
  /** What each object held when its attachment was first stored. */
  first = new Map<string, number[]>()
  /** What a read gave, for the test to judge. */
  lastRead: { device: number; attachment: number; name: string | null; pending: boolean } | undefined
  /** A write that was taken from someone who could not have known the attachment. */
  unseen: string | undefined

  constructor() {
    resetNames()
  }

  /** The device that made an attachment, and what is in a part of it. Both follow from its number. */
  static owner = (attachment: number) => attachment % 3
  static content = (attachment: number, part: number) => 100 * (part + 1) + attachment

  private say(to: number, attachment: number, said: number | string | undefined) {
    if (said !== undefined) this.said.push({ step: this.steps.length - 1, to, attachment, said })
  }

  /** The actor says an attachment is stored, to each open socket whose identity may read it. Said once, and not kept. */
  private tell(id: number) {
    if (broken.untold) return
    for (const device of [...this.connected].sort()) {
      if (!this.actor.mayRead(device, id)) continue
      this.say(device, id, 'stored')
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
    this.say(device, attachment, answer === null ? 404 : answer === 'pending' ? 409 : 200)
    // Told since it asked, the device asks again.
    if (told && !broken.lateAnswer) this.ask(device, attachment)
    else if (answer === 'pending') this.waiting.get(device)!.add(attachment)
    else this.waiting.get(device)!.delete(attachment)
  }

  step(s: Step) {
    this.steps.push(s)
    this.take(s)
    this.history.push({ at: this.now, state: this.actor.snapshot() })
  }

  private take(s: Step) {
    this.lastRead = undefined
    switch (s.do) {
      case 'pass':
        this.now += s.time
        return
      case 'ask': {
        // On the socket, as a write is.
        if (!this.connected.has(s.device)) return
        const size = s.size ?? PARTS
        const answer = this.actor.ask(s.device, s.attachment, size, this.now)
        this.say(s.device, s.attachment, typeof answer === 'object' ? answer.upload : answer)
        // Marks are of one upload. Told of another, the device has none.
        if (typeof answer === 'object' && this.kept.get(s.attachment)?.upload !== answer.upload) this.kept.set(s.attachment, { upload: answer.upload, size, marks: [] })
        break
      }
      case 'send': {
        const upload = this.kept.get(s.attachment)?.upload
        if (upload === undefined) return
        const may = this.actor.may(s.device, s.attachment, upload, this.now)
        if (may === true) this.sending.push({ device: s.device, attachment: s.attachment, upload, part: s.part, content: s.content ?? World.content(s.attachment, s.part) })
        else this.say(s.device, s.attachment, may)
        break
      }
      case 'put': {
        const [sent] = this.sending.splice(s.which, 1)
        if (sent) this.reports.push({ ...sent, answer: this.storage.put(sent.upload, sent.part, sent.content) })
        break
      }
      case 'report': {
        const [report] = this.reports.splice(s.which, 1)
        if (!report || s.lost) return
        const kept = this.kept.get(report.attachment)
        this.say(report.device, report.attachment, report.answer === 'gone' ? 409 : 204)
        if (report.answer === 'gone') this.actor.gone(report.attachment, report.upload, this.now)
        else if (kept?.upload === report.upload) kept.marks[report.part] = report.answer
        break
      }
      case 'complete': {
        const kept = this.kept.get(s.attachment)
        if (!kept) return
        const marks = Array.from(kept.marks).filter((mark) => mark !== undefined)
        if (marks.length < kept.size && !s.early) return
        this.say(s.device, s.attachment, this.actor.complete(s.device, s.attachment, kept.upload, marks, this.now, s.stops))
        break
      }
      case 'end': {
        const held = this.actor.attachments.get(s.attachment)
        if (held) this.storage.abort(held.name)
        return
      }
      case 'write': {
        if (!this.connected.has(s.device)) return
        const mayName = this.actor.attachments.get(s.attachment)?.grantedTo === s.device || this.actor.shown(s.device, s.attachment)
        const taken = this.actor.write(s.device, s.key, { id: s.attachment, size: s.size ?? (this.actor.attachments.get(s.attachment)?.size ?? PARTS) }, s.visibleTo, this.now)
        this.say(s.device, s.attachment, taken ? 'applied' : 'rejected')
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
        this.actor.restore(moments.at(-1 - (s.back % moments.length))!.state)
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
      if (held.state === 'stored' && !this.first.has(held.name) && this.storage.objects.has(held.name)) this.first.set(held.name, [...this.storage.objects.get(held.name)!])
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
      else if (held.size !== row.reference.size) wrong.push(`row ${key} says size ${row.reference.size} of an attachment registered with ${held.size}`)
    }
    for (const [id, held] of attachments) {
      if (held.state === 'granted') continue
      const bytes = this.storage.objects.get(held.name)
      if (bytes === undefined) wrong.push(`attachment ${id} is stored and its bytes are gone`)
      else if (bytes.length !== held.size) wrong.push(`attachment ${id} is stored with ${bytes.length} parts and not ${held.size}`)
      else if (this.first.has(held.name) && bytes.join() !== this.first.get(held.name)!.join()) wrong.push(`attachment ${id}'s bytes changed after it was stored`)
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
