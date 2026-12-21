import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import type { Readable } from 'node:stream'
import { buildSync } from 'esbuild'
import * as workerd from 'workerd'
import type { Ask, Change, FromDevice, Operation, Page, Result, Value, Welcome } from '@mofu-sync/server'
import { encoder, fromActor } from '@mofu-sync/definition/wire'

/** A generation of a test's: any bytes are one, and these are a name's. */
export const hex = (text: string) => Buffer.from(text).toString('hex')
/** What a test's own socket says and hears, where it sends no bytes of a column's: the messages as the code holds them. */
export const plain = encoder({ tables: [] })
export const heard = (e: MessageEvent) => fromActor(new Uint8Array(e.data as ArrayBuffer))

/** A Worker, what its imports are to stand for, and the actors it exports by the names of their bindings: `TestActor` alone, where it is not said. */
export type Script = { entry: string; alias?: Record<string, string>; actors?: Record<string, string>; flags?: string[] }
const ours: Script = { entry: new URL('./actor.ts', import.meta.url).pathname }
const built = new Map<Script, string>()
const build = (script: Script) => {
  const { entry, alias } = script
  if (!built.has(script)) built.set(script, buildSync({ entryPoints: [entry], bundle: true, format: 'esm', write: false, external: ['cloudflare:workers'], target: 'es2024', loader: { '.sql': 'text' }, ...(alias && { alias }) }).outputFiles[0]!.text)
  return built.get(script)!
}

const config = (actors: [binding: string, name: string][], flags: string[]) => `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [(name = "main", worker = .actor), (name = "disk", disk = (path = "do", writable = true))],
  sockets = [(name = "http", address = "127.0.0.1:0", http = (), service = "main")]
);
const actor :Workerd.Worker = (
  modules = [(name = "actor.js", esModule = embed "actor.js")],
  compatibilityDate = "2026-06-01",
  compatibilityFlags = [${flags.map((f) => `"${f}"`).join(', ')}],
  durableObjectNamespaces = [${actors.map(([binding, name]) => `(className = "${name}", uniqueKey = "${binding.toLowerCase()}", enableSql = true)`).join(', ')}],
  durableObjectStorage = (localDisk = "disk"),
  bindings = [${actors.map(([binding, name]) => `(name = "${binding}", durableObjectNamespace = "${name}")`).join(', ')}]
);
`
/** workerd with the test's actor in it, its storage in a folder. */
export class Host {
  folder: string
  at = ''
  process?: ChildProcess
  private actors: [binding: string, name: string][]
  private flags: string[]
  constructor(folder: string, script = ours) {
    this.folder = folder
    this.actors = Object.entries(script.actors ?? { ACTORS: 'TestActor' })
    this.flags = script.flags ?? []
    mkdirSync(`${folder}/do`)
    writeFileSync(`${folder}/actor.js`, build(script))
  }
  private closed?: Promise<void>
  async start() {
    writeFileSync(`${this.folder}/config.capnp`, config(this.actors, this.flags))
    // Let workerd bind its own ephemeral port. Probing an unused port and
    // reopening it races the other suites and can send requests to a peer.
    const output = process.env.LOG ? 'inherit' : 'ignore'
    const child = this.process = spawn(
      (workerd as unknown as { default: { default: string } }).default.default,
      ['serve', 'config.capnp', '--experimental', '--control-fd=3'],
      { cwd: this.folder, stdio: ['ignore', output, output, 'pipe'] },
    )
    this.closed = new Promise((done) => child.once('close', () => done()))
    const control = createInterface({ input: child.stdio[3] as Readable })
    try {
      this.at = await new Promise<string>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Timed out starting workerd. Use LOG=1 to see its output.')), 15_000)
        child.once('error', reject)
        child.once('close', (code, signal) => {
          clearTimeout(timeout)
          reject(new Error(`workerd exited during startup (${signal ?? code}). Use LOG=1 to see its output.`))
        })
        control.on('line', (line) => {
          try {
            const event = JSON.parse(line)
            if (event.event === 'listen' && event.socket === 'http' && event.port > 0) {
              clearTimeout(timeout)
              resolve('127.0.0.1:' + event.port)
            }
          } catch (error) {
            reject(error)
          }
        })
      })
      return this
    } catch (error) {
      await this.stop()
      throw error
    } finally {
      control.close()
    }
  }
  async stop() {
    // At once, as when the machine goes.
    this.process?.kill('SIGKILL')
    await this.closed
    this.process = undefined
  }
  async tell(what: string, about: object = {}) {
    return (await fetch(`http://${this.at}/do/${what}`, { method: 'POST', body: JSON.stringify(about) })).json() as Promise<any>
  }
}
export const until = async (what: string, is: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms
  while (!is()) {
    if (Date.now() > end) throw new Error(`it was waited for in vain: ${what}`)
    await new Promise((r) => setTimeout(r, 2))
  }
}

type Held = { gens: string[]; values: Record<string, Value>; versions: Record<string, number>; arrival: number }

/**
 * A device, as little of one as the tests need: its confirmed rows, an outbox sent a batch at a time, and where it stands.
 * The rules of a device are the model's, and are checked with it.
 */
export class Client {
  host: Host
  id: string
  identity: string
  rows = new Map<string, Held>()
  outbox: Operation[] = []
  results: Result[] = []
  lost: Operation[] = []
  actor: string | null = null
  cursor: number | null = null
  caughtUp = false
  messages = 0
  largest = 0
  full = 0
  /** It reads what it is sent and keeps no row, so as not to be what is measured. */
  keepsNothing = false
  /** It asks for no part after the one it has, until `next` is called. */
  stalled = false
  /** The last operation of the batch that is in flight. It stays the same batch until it is confirmed, on a later socket too. */
  private sent = 0
  private pushedHere = false
  private seq = 0
  private ws?: WebSocket
  private welcome?: Welcome
  private part: Change[] = []
  private paged?: (page: Page) => void

  constructor(host: Host, id: string, identity: string) {
    this.host = host
    this.id = id
    this.identity = identity
  }
  async connect() {
    this.ws?.close()
    this.caughtUp = this.pushedHere = false
    this.part = []
    const ws = new WebSocket(`ws://${this.host.at}/?as=${this.identity}`)
    this.ws = ws
    ws.binaryType = 'arraybuffer'
    ws.addEventListener('message', (e) => ws === this.ws && this.read(e.data as ArrayBuffer))
    ws.addEventListener('close', () => {
      if (ws === this.ws) this.ws = undefined
    })
    await new Promise((open, no) => (ws.addEventListener('open', open), ws.addEventListener('error', no)))
    this.say({ type: 'hello', contract: '01', client: this.id, account: this.identity, actor: this.actor, cursor: this.cursor, syncedIdentity: this.identity })
  }
  disconnect() {
    const ws = this.ws
    this.ws = undefined
    this.caughtUp = false
    ws?.close()
  }
  get open() {
    return !!this.ws
  }
  next() {
    this.say({ type: 'next' })
  }
  /** The page that answers. It is only looked at: this client holds no partition. */
  ask(what: Ask) {
    this.say(what)
    return new Promise<Page>((answered) => (this.paged = answered))
  }
  private say(m: FromDevice) {
    this.ws!.send(plain.fromDevice(m))
  }
  private read(data: ArrayBuffer) {
    const m = fromActor(new Uint8Array(data))
    if (m.type !== 'welcome' && m.type !== 'changes' && m.type !== 'page') return
    this.messages++
    this.largest = Math.max(this.largest, data.byteLength)
    if (m.type === 'welcome') return void (this.welcome = m)
    if (m.type === 'page') return this.paged?.(m)
    for (const c of m.changes) this.part.push(c)
    if (m.more) return this.stalled ? undefined : this.next()
    if (m.after === undefined) {
      this.full++
      // Another actor: what was made on the rows of the old is not sent to it.
      if (this.actor !== null && this.actor !== this.welcome!.actor) this.lost.push(...this.outbox.splice(0)), (this.sent = 0)
      this.actor = this.welcome!.actor
      this.rows.clear()
    } else if (m.after !== this.cursor) throw new Error(`a message after ${m.after} reached a device at ${this.cursor}`)
    if (!this.keepsNothing) for (const c of this.part) if (c.table === 'tasks') this.take(c)
    this.part = []
    this.cursor = m.version
    if (m.batch) {
      this.results.push(...(m.results ?? []).filter(([seq]) => this.outbox.some((o) => o.seq === seq)))
      this.outbox = this.outbox.filter((o) => o.seq > m.batch!.number)
      if (this.sent <= m.batch.number) this.sent = 0
    }
    if (m.caughtUp) this.caughtUp = true
    this.push()
  }
  private take(c: Change) {
    const key = c.key[0] as string
    if (c.kind === 'delete') return void this.rows.delete(key)
    if (c.kind === 'insert') return void this.rows.set(key, { gens: [c.gen, ...(c.gens ?? [])], values: { ...c.values }, versions: c.versions ?? {}, arrival: c.arrival })
    const row = this.rows.get(key)!
    row.gens.push(...(c.gens ?? []))
    Object.assign(row.values, c.values)
    Object.assign(row.versions, c.versions)
  }
  push() {
    if (!this.caughtUp || !this.ws || this.outbox.length === 0 || (this.sent && this.pushedHere)) return
    this.sent ||= this.outbox.at(-1)!.seq
    this.pushedHere = true
    this.say({ type: 'push', batch: this.sent, ops: this.outbox.filter((o) => o.seq <= this.sent) })
  }
  insert(key: string, title: string) {
    this.outbox.push({ seq: ++this.seq, table: 'tasks', key: [key], gen: hex(`${this.id}.${this.seq}`), kind: 'insert', values: { id: key, title, state: 'open', votes: 0 }, seen: this.cursor ?? 0 })
    this.push()
  }
  set(key: string, column: string, value: Value) {
    const row = this.rows.get(key)
    if (!row) return
    this.outbox.push({ seq: ++this.seq, table: 'tasks', key: [key], gen: row.gens[0]!, kind: 'update', values: { [column]: { value, base: row.versions[column] ?? row.arrival } } })
    this.push()
  }
  vote(key: string) {
    const row = this.rows.get(key)
    if (!row) return false
    this.outbox.push({ seq: ++this.seq, table: 'tasks', key: [key], gen: row.gens[0]!, kind: 'update', amounts: { votes: { amount: 1 } } })
    this.push()
    return true
  }
  delete(key: string) {
    const row = this.rows.get(key)
    if (!row) return
    this.outbox.push({ seq: ++this.seq, table: 'tasks', key: [key], gen: row.gens[0]!, kind: 'delete' })
    this.push()
  }
  /** Connected, with nothing left to send and nothing missed. */
  async settle(version?: number) {
    for (let i = 0; i < 20; i++) {
      try {
        if (!this.ws) await this.connect()
        await until('a device settles', () => !this.ws || (this.caughtUp && this.outbox.length === 0 && (version === undefined || this.cursor! >= version)), 20_000)
        if (this.ws) return
      } catch (e) {
        if (i === 19) throw e
        this.ws = undefined
      }
    }
    throw new Error('the device does not settle')
  }
  get held() {
    return [...this.rows.values()].map((r) => r.values).sort((x, y) => (x.id! < y.id! ? -1 : 1))
  }
}
