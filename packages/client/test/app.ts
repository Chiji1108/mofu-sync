import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { digest, type Manifest } from '@mofu-sync/definition'
import { Host, until } from '../../durable-objects/test/host.ts'
import { manifest } from '../../durable-objects/test/manifest.ts'
import { mofu, type Mofu, type OperationOutcome, type Status } from '../src/index.ts'
import { nodeDatabase } from './node.ts'

const folder = mkdtempSync(`${tmpdir()}/mofu-client-`)
const running: { stop(): Promise<void> | void }[] = []
export const stopAll = async () => {
  for (const r of running.reverse()) await r.stop()
  rmSync(folder, { recursive: true })
}
let n = 0
/** A server of its own. */
export const host = async (limits?: object) => {
  const h = new Host(mkdtempSync(`${folder}/h${n++}-`))
  await h.start()
  running.push(h)
  if (limits) await h.tell('mode', { mode: 'well', limits }).catch(() => {})
  return h
}

/** An app on a device, with its database and what it was told. */
export class App {
  db = new DatabaseSync(':memory:')
  sync!: Mofu
  status: Status[] = []
  outcomes: OperationOutcome[] = []
  pending: string[] = []
  sockets = 0
  messages = 0
  /** What it says from now on does not arrive: the connection is gone, and the device does not know yet. */
  lost = false
  private heard = new Set<() => void>()
  /** Who is signed in at the server, and whose the database is. */
  as: string
  account: string
  host: Host
  constructor(host: Host, as: string) {
    this.host = host
    this.as = this.account = as
    this.db.exec(`create table tasks (id text primary key not null, title text not null, state text not null default 'open', votes integer not null default 0, workspace text, draft integer); create table lines (id text primary key not null, room text not null, body text not null, workspace text); create table marks (line text not null, who text not null, workspace text, primary key (line, who))`)
    running.push({ stop: () => this.sync?.close() })
  }
  async open(of: Manifest = manifest, deaf = false) {
    this.sync?.close()
    this.sync = await mofu({
      account: this.account,
      database: { ...nodeDatabase(() => this.db), committed: (l) => (this.heard.add(l), () => void this.heard.delete(l)), alone: (run) => run() },
      tables: { definition: { format: 1, digest: digest(of), manifest: of }, actor: 'workspace' },
      server: 'ws://mofu',
      socket: () => {
        this.sockets++
        const ws = new WebSocket(`ws://${this.host.at}/?as=${this.as}`)
        ws.addEventListener('message', () => this.messages++)
        const send = ws.send.bind(ws)
        ws.send = (data) => void (this.lost || send(data))
        return ws
      },
    })
    if (!deaf) this.sync.outcomes((o) => this.outcomes.push(o))
    this.sync.pending((p) => (this.pending = p))
    this.one.status((s) => this.status.push(s))
    return this
  }
  get one() {
    return this.sync.actor('one')
  }
  write(query: string, ...params: (string | number)[]) {
    this.db.prepare(query).run(...params)
    for (const l of this.heard) l()
  }
  lines(room = 'a') {
    return this.db.prepare('select l.id from lines l join mofu_rows r on r."table" = \'lines\' and r."key" = quote(l.id) where room = ? order by r.arrival').all(room).map((r) => r.id as string)
  }
  make(id: string, title = id) {
    this.write(`insert into tasks (id, title, workspace) values (?, ?, 'one')`, id, title)
  }
  /** Outcomes the app has not dealt with. */
  get kept() {
    return this.db.prepare('select count(*) as n from mofu_outcomes').get()!.n as number
  }
  get now() {
    return this.status.at(-1)
  }
  get rows() {
    return this.db.prepare('select id, title, state, votes from tasks order by id').all().map((r) => ({ ...r }))
  }
  synced = () => until(`${this.as} is synced`, () => this.now === 'synced')
}
