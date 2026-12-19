// The attachments of one sync actor, as a device has them: a file copied into the device's store and sent in parts beside the
// rows, and the bytes of others' read from the server (website/content/docs/spec/(protocol)/attachments.md, "What the device does").

import type { Reference } from '@mofu-sync/definition'
import type { Attach, Attached } from '@mofu-sync/server'
import type { Device, Sending } from './device.ts'
import type * as Api from './types.ts'

type Live<T> = Api.Live<T>

/** A file is sent in parts of this many bytes, the last one whatever is left. */
const PART = 8_388_608

/** What the attachments need of their actor. */
export type Host = {
  name: string
  device: Device
  /** Where this device keeps the bytes. Without it the app has no attachments. */
  files?: Api.Files
  /** The address of an attachment: it does not change. */
  url(id: string): string
  /** A request that says who is asking, as the socket does. */
  request(url: string, init?: RequestInit): Promise<Response>
  /** Whether this tab has a socket the actor has welcomed. */
  welcomed(): boolean
  /** Something is said on that socket, where there is one. */
  say(m: Attach): void
  /** Something of the attachments changed: every tab looks again. */
  changed(): void
  /** A wait for something that is looked for whenever something was written or received. */
  until<T>(find: () => Promise<T | undefined>, signal?: AbortSignal): Promise<T>
  watch<T>(first: T, find: () => Promise<T>): Live<T>
  report(e: unknown): void
  /** The clock, in milliseconds. */
  now(): number
}

const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')

export class Attachments implements Api.Attachments {
  private host: Host
  /** The attachments asked about on this socket, and those it has answered for. */
  private asked = new Set<string>()
  private answered = new Set<string>()
  private sending = false
  /**
   * Of each file the server did not take: how many times in a row, when it is next sent, which is later each time as a connection
   * is tried, and how many parts it had reached. Each file waits for itself, and the others are sent meanwhile.
   */
  private waits = new Map<string, { tries: number; notBefore: number; reached: number }>()
  /** Where each attachment somebody asks of is, and how to look again. */
  private located = new Map<string, Set<() => void>>()
  /** Those whose bytes were found missing from the store, said once. */
  private missing = new Set<string>()
  readonly uploads: Live<Api.Upload[]>

  constructor(host: Host) {
    this.host = host
    this.uploads = host.watch<Api.Upload[]>([], async () =>
      (await host.device.filesToSend(host.name)).map((f) => ({
        id: f.id,
        size: f.size,
        sent: Math.min(f.size, f.marks.filter(Boolean).length * PART),
        ...(f.state !== 'unsent' && { rejected: f.state }),
      })),
    )
  }
  private get store(): Api.Files {
    return this.host.files ?? fail('this app keeps no attachments: `mofu()` was given no `attachments`')
  }

  // ---- what the app asks ----

  create = async <A = undefined>(file: Blob, options: { name?: string; meta?: A } = {}): Promise<Reference<A>> => {
    const { store, host } = this
    if (file.size === 0) throw new Error('an attachment is not empty')
    const id = hex(crypto.getRandomValues(new Uint8Array(16)))
    const type = file.type || 'application/octet-stream'
    const name = options.name ?? (file as { name?: string }).name
    await store.write(id, file)
    await host.device.fileMade(host.name, id, file.size, type)
    await this.makeRoom()
    host.changed()
    return { id, size: file.size, type, ...(name !== undefined && { name }), ...(options.meta !== undefined && { meta: options.meta }) } as Reference<A>
  }

  location = (reference: Reference<any>): Live<Api.AttachmentLocation | undefined> => {
    const { id } = reference
    let value: Api.AttachmentLocation | undefined
    const listeners = new Set<() => void>()
    let turn = 0
    const look = async () => {
      const mine = ++turn
      const found = await this.locate(reference).catch(() => undefined)
      // Asked again meanwhile: that answer is the later word.
      if (mine !== turn || JSON.stringify(found && { ...found, file: undefined }) === JSON.stringify(value && { ...value, file: undefined })) return
      value = found
      for (const l of [...listeners]) l()
    }
    return {
      get current() {
        return value
      },
      subscribe: (changed) => {
        const own = () => changed()
        if (listeners.size === 0) this.locating(id, look, true)
        listeners.add(own)
        void look()
        return () => {
          listeners.delete(own)
          if (listeners.size === 0) this.locating(id, look, false)
        }
      },
    }
  }
  private locating(id: string, look: () => void, on: boolean) {
    const all = this.located.get(id) ?? new Set()
    if (on) this.located.set(id, all.add(look))
    else if (all.delete(look) && all.size === 0) this.located.delete(id)
  }
  /** Where the bytes are, as far as it can be known now: nothing where the server cannot be asked. */
  private async locate({ id, type }: Reference<any>): Promise<Api.AttachmentLocation | undefined> {
    const file = await this.host.files?.read(id)
    if (file) return { at: 'device', file: typed(file, type) }
    const url = this.host.url(id)
    const { status } = await this.host.request(url, { method: 'HEAD' })
    if (status === 200) return { at: 'server', url }
    if (status === 409) return { at: 'pending' }
    return status === 404 || status === 403 ? { at: 'unavailable' } : undefined
  }

  download = async (reference: Reference<any>, { signal }: Api.Waiting = {}): Promise<Blob> => {
    const { store, host } = this
    const { id, size, type } = reference
    for (;;) {
      const here = await store.read(id)
      if (here) return typed(here, type)
      // A server that was not reached gave no answer, which is one all the same: it is asked again when something is heard, as below.
      let asked = false
      const answer = await host.until(async () => {
        if (asked) return undefined
        asked = true
        return host.request(host.url(id), { signal }).catch((e) => (signal?.aborted ? Promise.reject(e) : null))
      }, signal)
      if (answer?.status === 200) {
        const file = await answer.blob()
        if (file.size !== size) throw new Error('an attachment is not as long as its reference says')
        await store.write(id, file)
        await host.device.fileKept(host.name, id, size, type)
        await this.makeRoom()
        host.changed()
        return typed(file, type)
      }
      if (answer?.status === 404 || answer?.status === 403) throw new Error('the attachment was released, or is not this person\'s to read')
      // Not there yet, or the server did not answer: it is asked again when something is heard, of this attachment or of the connection.
      await new Promise<void>((heard, aborted) => {
        const done = () => (this.locating(id, done, false), signal?.removeEventListener('abort', stop), heard())
        const stop = () => (this.locating(id, done, false), aborted(signal!.reason))
        this.locating(id, done, true)
        signal?.addEventListener('abort', stop)
        if (signal?.aborted) stop()
      })
    }
  }

  /** The oldest of what may leave the store leaves it, until it is no more than it may be. */
  private async makeRoom() {
    const { store, host } = this
    if (store.maxBytes === undefined) return
    const kept = await store.list()
    let room = store.maxBytes - kept.reduce((sum, f) => sum + f.size, 0)
    if (room >= 0) return
    const may = await host.device.filesRemovable()
    for (const f of kept.sort((x, y) => x.read.getTime() - y.read.getTime())) {
      if (room >= 0) break
      if (!may.has(f.id)) continue
      await store.remove(f.id)
      await host.device.fileRemoved(f.id)
      room += f.size
    }
  }

  // ---- what the one that connects does ----

  /** @internal The socket is gone: what was asked on it is asked again on the next. */
  lost() {
    this.asked.clear()
    this.answered.clear()
  }
  /**
   * @internal Asks the actor about each attachment made here that it has not been asked about on this socket, and goes on sending.
   * Whether it has answered for every one: until then no batch is sent, for a row may reference one.
   */
  async ready(): Promise<boolean> {
    const { host } = this
    if (!host.files) return true
    const unsent = await host.device.filesToSend(host.name)
    for (const f of unsent) {
      if (this.asked.has(f.id)) continue
      this.asked.add(f.id)
      host.say({ type: 'attach', id: f.id, size: f.size, mediaType: f.type })
    }
    void this.send(unsent)
    return unsent.every((f) => this.answered.has(f.id))
  }
  /** @internal The actor's answer. */
  async attached({ type: _, id, ...answer }: Attached) {
    await this.host.device.fileAttached(this.host.name, id, answer)
    this.answered.add(id)
    this.host.changed()
  }
  /** @internal The actor says an attachment is stored, to whoever may read it. */
  async stored(id: string) {
    await this.host.device.fileAttached(this.host.name, id, { stored: true })
    this.host.changed()
  }
  /** @internal Something was heard of an attachment, or of the connection: whoever waits for one looks again. */
  heard(id?: string) {
    for (const [of, looks] of this.located) if (id === undefined || of === id) for (const look of [...looks]) look()
  }

  /** Sends what is not sent, one part at a time, for as long as the socket is there. */
  private async send(unsent: Sending[]) {
    if (this.sending || !this.host.files) return
    this.sending = true
    try {
      for (const f of unsent) {
        if (f.state !== 'unsent' || !f.upload || !this.answered.has(f.id) || this.host.now() < (this.waits.get(f.id)?.notBefore ?? 0)) continue
        try {
          if (!(await this.sendOne(f, f.upload))) break
        } catch (e) {
          // The server was not reached, for this file or any other. It is tried again when the device looks, after a while.
          this.later(f.id)
          if (!(e instanceof TypeError)) this.host.report(e)
          break
        }
      }
    } finally {
      this.sending = false
    }
  }
  /** Whether to go on to the next: not where the socket is gone. */
  private async sendOne(f: Sending, upload: string): Promise<boolean> {
    const { host } = this
    const file = await this.store.read(f.id)
    if (!file) {
      // Lost with the device's storage, outside Mofu. Nothing here can send it.
      if (!this.missing.has(f.id)) host.report(new Error(`the bytes of attachment ${f.id} are not in this device's store: it cannot be sent`))
      this.missing.add(f.id)
      return true
    }
    const at = `${host.url(f.id)}/${upload}`
    const parts = Math.ceil(f.size / PART)
    const marks = [...f.marks]
    for (let i = 0; i < parts; i++) {
      if (marks[i]) continue
      if (!host.welcomed()) return false
      const answer = await host.request(`${at}/${i + 1}`, { method: 'PUT', body: file.slice(i * PART, (i + 1) * PART) })
      const mark = answer.headers.get('etag')
      if (answer.status !== 204 || !mark) return this.refused(f, answer.status)
      marks[i] = mark
      // Further than it ever was: the server takes it. A part sent again after its marks were found wrong says nothing of that.
      const wait = this.waits.get(f.id)
      if (wait && marks.filter(Boolean).length > wait.reached) wait.tries = 0
      await host.device.fileMarked(host.name, f.id, upload, i, mark)
      host.changed()
    }
    if (!host.welcomed()) return false
    const { status } = await host.request(at, { method: 'POST', body: JSON.stringify(marks) })
    if (status === 204) {
      this.waits.delete(f.id)
      await host.device.fileAttached(host.name, f.id, { stored: true })
      // What the server has may leave the store.
      await this.makeRoom()
      host.changed()
      return true
    }
    // The marks are not of the parts storage has: every part is sent again, and not at once, for it may be so again.
    if (status === 400) {
      await host.device.fileUnmarked(host.name, f.id)
      this.later(f.id, parts)
    }
    return this.refused(f, status === 400 ? 409 : status)
  }
  /** Not sent again at once: a second, and each time twice as long, up to five minutes. A part is 8 MiB, and a server that takes none takes none the sooner for it. */
  private later(id: string, reached = 0) {
    const wait = this.waits.get(id) ?? { tries: 0, notBefore: 0, reached: 0 }
    wait.reached = Math.max(wait.reached, reached)
    wait.notBefore = this.host.now() + Math.min(300_000, 1000 * 2 ** wait.tries++)
    this.waits.set(id, wait)
  }
  /** After a 404 or a 409 the actor is asked again, and the device does what it is told. Anything else is tried later, and the next file now. */
  private refused(f: Sending, status: number): boolean {
    if (status !== 404 && status !== 409) return this.later(f.id), true
    this.asked.delete(f.id)
    this.answered.delete(f.id)
    this.host.changed()
    return true
  }
}

/** A store need not keep what kind of file it is: the reference says. */
const typed = (file: Blob, type: string) => (file.type === type ? file : file.slice(0, file.size, type))
const fail = (what: string): never => {
  throw new Error(what)
}
