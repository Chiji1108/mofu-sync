import type { Key, Value, Values } from '@mofu-sync/definition/messages'
import { sees, type Table } from './rows.ts'
import { first, type Sql } from './sql.ts'

// The actor's table of attachments, which rows reference them, and the objects it has released
// (website/content/docs/spec/(protocol)/attachments.md). The bytes are in object storage, beside the actor: it is asked through
// `Storage`, answers after a time, and no byte passes through here.

/** A file is sent in parts of this many bytes, the last one whatever is left. */
export const partBytes = 8_388_608
/** The most a reference may be, in bytes of UTF-8, and the most bytes it may say. */
const referenceMax = 4096
const sizeMax = 83_886_080_000
/** The most parts storage takes of one upload. */
const partsMax = 10_000

/**
 * What the actor needs of object storage. Each throws where storage cannot be reached or does not answer: then it has refused
 * nothing, and nothing is changed.
 */
export type Storage = {
  /** Begins a multipart upload under a name. What storage calls the upload. */
  begin(name: string): Promise<string>
  /** Makes the object of the parts their marks name, in order: how many bytes it is. Nothing where storage refuses: it has no such upload, or the marks are not of its parts. */
  complete(name: string, upload: string, marks: string[]): Promise<number | undefined>
  /** Ends an upload. That there is none is not an error. */
  abort(name: string, upload: string): Promise<void>
  /** How many bytes the object under a name is, where there is one. */
  size(name: string): Promise<number | undefined>
  /** Deletes objects. That there is none under a name is not an error. */
  delete(names: string[]): Promise<void>
}

export type AttachmentOptions = {
  /** The largest attachment taken, in bytes. */
  maxBytes: number
  storage: Storage
  /** How long an attachment no row references is kept before it is released, and a grant nobody sends to before it ends, in milliseconds: an hour where nothing is said. */
  unreferenced?: number
  /** How long a released object is kept before it is deleted, in milliseconds: thirty days where nothing is said. */
  kept?: number
  /** A name in storage that was never given before: random where nothing is said. */
  newName?: () => string
}
type Host = {
  now: () => number
  /** Whether an identity may connect, and write. */
  access: (identity: string) => { writes: boolean } | undefined
  /** An attachment has been kept as stored. */
  stored: (id: string) => void
  failed: (error: unknown) => void
}

export type Held = { id: string; state: 'granted' | 'stored'; at: number; size: number; type: string; identity: string; name: string; upload: string | null }

const utf8 = new TextEncoder()
const members = ['id', 'size', 'type', 'name', 'meta']
export const isId = (id: unknown): id is string => typeof id === 'string' && /^[0-9a-f]{32}$/.test(id)
export const isSize = (size: unknown): size is number => Number.isSafeInteger(size) && (size as number) >= 1 && (size as number) <= sizeMax

/** A reference as a column holds it, or none where the text is not one. */
export function referenceOf(value: Value): { id: string; size: number } | undefined {
  if (typeof value !== 'string' || utf8.encode(value).length > referenceMax) return undefined
  let r: Record<string, unknown>
  try {
    r = JSON.parse(value)
  } catch {
    return undefined
  }
  if (typeof r !== 'object' || r === null || Array.isArray(r) || !Object.keys(r).every((m) => members.includes(m))) return undefined
  if (!isId(r.id) || !isSize(r.size) || typeof r.type !== 'string' || ('name' in r && typeof r.name !== 'string')) return undefined
  return { id: r.id, size: r.size }
}

/** An answer over HTTP that is only its status. */
export type Status = 204 | 400 | 403 | 404 | 409 | 503
const random = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('')
/** How many parts an attachment of so many bytes is sent in. */
export const partsOf = (size: number) => Math.ceil(size / partBytes)

export class Attachments {
  private sql: Sql
  private tables: Map<string, Table>
  private host: Host
  private now: () => number
  private storage?: Storage
  private maxBytes: number
  private unreferenced: number
  private kept: number
  private newName: () => string
  /** The attachment columns of each table that has one. */
  private columns = new Map<string, string[]>()
  /** What is being done with each attachment's upload, and what waits behind it. */
  private busy = new Map<string, Promise<unknown>>()

  /** With no options the app takes no attachment: none is granted, so no row references one. */
  constructor(sql: Sql, tables: Map<string, Table>, options: AttachmentOptions | undefined, host: Host) {
    this.sql = sql
    this.tables = tables
    this.host = host
    this.now = host.now
    this.storage = options?.storage
    this.maxBytes = options?.maxBytes ?? 0
    this.unreferenced = options?.unreferenced ?? 60 * 60 * 1000
    this.kept = options?.kept ?? 30 * 24 * 60 * 60 * 1000
    this.newName = options?.newName ?? random
    for (const t of tables.values()) {
      const columns = [...t.columns.values()].filter((c) => c.attachment).map((c) => c.name)
      if (columns.length > 0) this.columns.set(t.name, columns)
    }
  }
  /** Whether any table has an attachment column. Where none has, there is nothing here to keep. */
  static among(tables: Iterable<Table>): boolean {
    return [...tables].some((t) => [...t.columns.values()].some((c) => c.attachment))
  }

  /** One thing at a time with an attachment's upload: what else is asked of it meanwhile waits for the outcome. */
  private one<T>(id: string, body: () => T | Promise<T>): Promise<T> {
    const after = (this.busy.get(id) ?? Promise.resolve()).then(body)
    const settled = after.catch(() => {})
    this.busy.set(id, settled)
    void settled.then(() => this.busy.get(id) === settled && this.busy.delete(id))
    return after
  }

  // ---- what a device asks, on its socket and over HTTP ----

  /** A device asks to send an attachment it made: what it is told. Nothing, where what it sent is no such message. */
  attach(identity: string, writes: boolean, id: unknown, size: unknown, type: unknown): Promise<{ stored: true } | { upload: string } | { refused: 'too large' | 'taken' } | undefined> | undefined {
    if (!isId(id) || typeof type !== 'string' || typeof size !== 'number') return undefined
    return this.one(id, async () => {
      // One who may only read is taken nothing from.
      const answer = writes ? this.ask(identity, id, size) : ({ refused: 'too large' } as const)
      if (answer !== 'begin') return answer
      const name = this.newName()
      this.grant(identity, id, size, type, name, await this.storage!.begin(name))
      return { upload: name }
    })
  }

  /** Asked beside the actor before a part is passed to storage: where it goes, or the answer in place of that. */
  part(identity: string, id: string, name: string, part: number, length: number): Promise<{ name: string; upload: string } | Status> {
    return this.one(id, () => {
      if (!this.host.access(identity)?.writes) return 403
      const held = isId(id) ? this.may(identity, id, name) : 404
      if (typeof held === 'number') return held
      const parts = partsOf(held.size)
      if (!Number.isSafeInteger(part) || part < 1 || part > parts || length !== (part < parts ? partBytes : held.size - (parts - 1) * partBytes)) return 400
      return { name, upload: held.upload! }
    })
  }

  /** The device has a mark for every part. */
  complete(identity: string, id: string, name: string, marks: unknown): Promise<Status> {
    return this.one(id, async () => {
      if (!this.host.access(identity)?.writes) return 403
      const held = isId(id) ? this.open(identity, id, name) : 404
      if (typeof held === 'number') return held
      if (!Array.isArray(marks) || marks.length !== partsOf(held.size) || !marks.every((m) => typeof m === 'string')) return 400
      return this.settle(held, (storage) => storage.complete(name, held.upload!, marks))
    })
  }

  /** Storage was found to have no such upload, by whoever passed a part to it. */
  gone(id: string, name: string): Promise<void> {
    return this.one(id, async () => {
      const held = isId(id) ? this.get(id) : undefined
      if (held?.state === 'granted' && held.name === name) await this.settle(held, async () => undefined)
    })
  }

  /**
   * An upload has been completed, or is gone: storage ended it for being open too long, will not complete it from the marks given,
   * or completed it just before the actor stopped. An object under its name of the attachment's size says that it was completed,
   * and the attachment is stored. Otherwise the name is given up, and another upload begun under another.
   */
  private async settle(held: Held, complete: (storage: Storage) => Promise<number | undefined>): Promise<204 | 409 | 503> {
    const storage = this.storage!
    try {
      const size = (await complete(storage)) ?? (await storage.size(held.name))
      if (size === held.size) {
        if (this.keep(held.id, held.name)) this.host.stored(held.id)
        return 204
      }
      const name = this.newName()
      const upload = await storage.begin(name)
      this.again(held.id, held.name, name, upload)
    } catch (e) {
      this.host.failed(e)
      return 503
    }
    // The name is released, so what may be under it is deleted in its time, whether or not this arrives.
    await storage.abort(held.name, held.upload!).catch(this.host.failed)
    return 409
  }

  /** Asked beside the actor before the bytes are read from storage: where they are, or the answer in place of that. */
  read(identity: string, id: string): Promise<{ name: string; type: string; size: number } | Status> {
    return this.one(id, () => {
      if (!this.host.access(identity)) return 403
      const held = this.readable(identity, id)
      if (!held) return 404
      return held.state === 'stored' ? { name: held.name, type: held.type, size: held.size } : 409
    })
  }

  // ---- the actor's tables ----

  setUp() {
    this.sql.run(`create table if not exists mofu_attachments (id text primary key, state text not null, at integer not null, size integer not null, type text not null, identity text not null, name text not null, upload text) without rowid`)
    this.sql.run(`create table if not exists mofu_references (tab text not null, key text not null, col text not null, attachment text not null, primary key (tab, key, col)) without rowid`)
    this.sql.run(`create index if not exists mofu_references_of on mofu_references (attachment)`)
    this.sql.run(`create table if not exists mofu_released (name text primary key, at integer not null)`)
  }

  get(id: string): Held | undefined {
    return first(this.sql.run('select * from mofu_attachments where id = ?', id)) as Held | undefined
  }

  /** What a device that asks to send is told, or that an upload is to be begun first. */
  private ask(identity: string, id: string, size: number): { stored: true } | { upload: string } | { refused: 'too large' | 'taken' } | 'begin' {
    if (!isSize(size) || size > this.maxBytes || partsOf(size) > partsMax) return { refused: 'too large' }
    const held = this.get(id)
    if (!held) return 'begin'
    if (held.identity !== identity || held.size !== size) return { refused: 'taken' }
    return held.state === 'stored' ? { stored: true } : { upload: held.name }
  }
  /** An upload was begun in storage under a name, for an attachment the actor does not have. */
  private grant(identity: string, id: string, size: number, type: string, name: string, upload: string) {
    this.sql.run('insert into mofu_attachments (id, state, at, size, type, identity, name, upload) values (?, ?, ?, ?, ?, ?, ?, ?)', id, 'granted', this.now(), size, type, identity, name, upload)
  }

  /** What a device sends is for the upload its attachment has now, and from the one it was granted to. Otherwise, what it is answered. */
  private open(identity: string, id: string, name: string): Held | 404 | 409 {
    const held = this.get(id)
    if (held?.identity !== identity) return 404
    return held.state === 'granted' && held.name === name ? held : 409
  }
  /** Asked before a part is given to storage. An upload still going is not one that was left. */
  private may(identity: string, id: string, name: string): Held | 404 | 409 {
    const held = this.open(identity, id, name)
    if (typeof held !== 'number') this.sql.run('update mofu_attachments set at = ? where id = ?', this.now(), id)
    return held
  }
  /** The bytes are in storage under the name the attachment has now. Whether that changed anything. */
  private keep(id: string, name: string): boolean {
    const held = this.get(id)
    if (held?.state !== 'granted' || held.name !== name) return false
    this.sql.run(`update mofu_attachments set state = 'stored', at = ?, upload = null where id = ?`, this.now(), id)
    return true
  }
  /** An upload that is gone, and was not completed, is given up for another under another name. Whether it was the one the attachment had. */
  private again(id: string, was: string, name: string, upload: string): boolean {
    const held = this.get(id)
    if (held?.state !== 'granted' || held.name !== was) return false
    this.sql.transaction(() => {
      this.release(was)
      this.sql.run('update mofu_attachments set name = ?, upload = ? where id = ?', name, upload, id)
    })
    return true
  }
  private release(name: string) {
    this.sql.run('insert or replace into mofu_released (name, at) values (?, ?)', name, this.now())
  }

  /** Whether some row that is for this identity references the attachment. */
  shown(identity: string, id: string): boolean {
    for (const r of [...this.sql.run('select tab, key from mofu_references where attachment = ?', id)]) {
      const row = this.tables.get(r.tab as string)?.get(JSON.parse(r.key as string) as Key)
      if (row && sees(row.visibility, identity)) return true
    }
    return false
  }
  private referenced(id: string): boolean {
    return first(this.sql.run('select 1 from mofu_references where attachment = ? limit 1', id)) !== undefined
  }
  /** Whose attachment it is, or whoever a row shows it to: the attachment, for them. */
  readable(identity: string, id: string): Held | undefined {
    const held = isId(id) ? this.get(id) : undefined
    return held && (held.identity === identity || this.shown(identity, id)) ? held : undefined
  }

  /**
   * Why a row may not be written with what it would leave in the attachment columns among `written`: none, where it may. From a
   * device, a reference is to an attachment the actor has, of that size, that its identity was granted or is shown by a row. The
   * app's own write on the server may leave any the actor has, of that size.
   */
  refused(table: string, values: Values, written: string[], identity: string | null): string | undefined {
    for (const c of this.columns.get(table) ?? []) {
      const value = values[c]
      if (!written.includes(c) || value === null || value === undefined) continue
      const reference = referenceOf(value)
      if (!reference) return 'not a reference to an attachment'
      const held = this.get(reference.id)
      if (!held || held.size !== reference.size) return 'no such attachment'
      if (identity !== null && held.identity !== identity && !this.shown(identity, reference.id)) return 'no such attachment'
    }
  }
  /** A row was written or deleted: which attachments it references is kept, and one that has just lost its last reference is counted from now. */
  wrote(table: string, key: Key, after: Values | undefined) {
    const columns = this.columns.get(table)
    if (!columns) return
    const k = JSON.stringify(key)
    for (const c of columns) {
      const before = first(this.sql.run('select attachment from mofu_references where tab = ? and key = ? and col = ?', table, k, c))?.attachment as string | undefined
      const now = after && referenceOf(after[c] ?? null)?.id
      if (before === now) continue
      if (now) this.sql.run('insert or replace into mofu_references (tab, key, col, attachment) values (?, ?, ?, ?)', table, k, c, now)
      else this.sql.run('delete from mofu_references where tab = ? and key = ? and col = ?', table, k, c)
      if (before && !this.referenced(before)) this.sql.run('update mofu_attachments set at = ? where id = ?', this.now(), before)
    }
  }
  /** Whether rows of the table, or of one whose rows follow its, may reference an attachment. */
  within(t: Table): boolean {
    return this.columns.has(t.name) || t.followed.some((child) => this.within(child))
  }

  /**
   * What the actor does on its own, from time to time: a grant no row references and nobody has sent to for a while ends, a stored
   * attachment no row has referenced for that long is released, and a released object that was kept its time is deleted: the
   * object first, and its name here once storage has said so. Where storage does not, the name stays and is tried again in an hour.
   */
  async sweep(): Promise<void> {
    const now = this.now()
    const ended: { name: string; upload: string }[] = []
    let deleted: string[] = []
    this.sql.transaction(() => {
      const idle = [...this.sql.run('select id, state, name, upload from mofu_attachments a where at < ? and not exists (select 1 from mofu_references r where r.attachment = a.id)', now - this.unreferenced)]
      for (const a of idle) {
        // Something is being done with its upload: it is looked at another time.
        if (this.busy.has(a.id as string)) continue
        if (a.state === 'granted') ended.push({ name: a.name as string, upload: a.upload as string })
        this.release(a.name as string)
        this.sql.run('delete from mofu_attachments where id = ?', a.id as string)
      }
      deleted = [...this.sql.run('select name from mofu_released where at < ? order by rowid', now - this.kept)].map((r) => r.name as string)
    })
    for (const { name, upload } of ended) await this.storage?.abort(name, upload).catch(this.host.failed)
    if (deleted.length === 0) return
    try {
      await this.storage?.delete(deleted)
      this.sql.run('delete from mofu_released where at < ?', now - this.kept)
    } catch (e) {
      this.host.failed(e)
      this.sql.run('update mofu_released set at = ? where at < ?', now - this.kept + 3_600_000, now - this.kept)
    }
  }
  /**
   * The actor is no more: every upload it had begun is ended and every object it named is deleted, those released among them. It
   * throws where storage does not answer, and is done again.
   */
  async forget(): Promise<void> {
    // Done already, with what the actor stored.
    if (!this.storage || !first(this.sql.run(`select 1 from sqlite_master where name = 'mofu_attachments'`))) return
    for (const a of [...this.sql.run(`select name, upload from mofu_attachments where state = 'granted'`)]) await this.storage.abort(a.name as string, a.upload as string)
    await this.storage.delete([...this.sql.run('select name from mofu_attachments union select name from mofu_released')].map((r) => r.name as string))
  }
  /** When there is next something to do on its own, if there is. */
  get due(): number | undefined {
    const idle = first(this.sql.run('select min(at) as at from mofu_attachments a where not exists (select 1 from mofu_references r where r.attachment = a.id)'))?.at as number | null
    const kept = first(this.sql.run('select min(at) as at from mofu_released'))?.at as number | null
    const times = [idle != null ? idle + this.unreferenced : undefined, kept != null ? kept + this.kept : undefined].filter((t) => t !== undefined)
    return times.length > 0 ? Math.min(...times) + 1 : undefined
  }
}
