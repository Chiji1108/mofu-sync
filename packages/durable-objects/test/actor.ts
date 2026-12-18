import { DurableObject } from 'cloudflare:workers'
import { credentials, Rejected, SyncActor, toActor, type ActorOptions, type Entry, type Key, type Values } from '../src/actor.ts'
import { manifest } from './manifest.ts'

// The actor the tests run in workerd. What it is told at /do/... is the test's to say: to write, to fail, to stop.

type Env = { ACTORS: DurableObjectNamespace<TestActor> }
type Mode = 'well' | 'throws' | 'stops' | 'none'

export class TestActor extends DurableObject<Env> {
  mofu: SyncActor
  mode: Mode
  born = Date.now()
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    const { sql } = ctx.storage
    this.count(sql)
    sql.exec(`create table if not exists tasks (id text primary key not null, title text not null, state text not null default 'open', votes integer not null default 0)`)
    sql.exec('create table if not exists lines (id text primary key not null, room text not null, body text not null)')
    sql.exec('create table if not exists marks (line text not null, who text not null, primary key (line, who))')
    sql.exec('create table if not exists access (identity text primary key, may text, membership text)')
    sql.exec('create table if not exists told (n integer primary key, after integer not null, version integer not null, changes integer not null)')
    this.mode = ctx.storage.kv.get<Mode>('mode') ?? 'none'
    this.mofu = new SyncActor(ctx, {
      manifest,
      tombstoneRetention: 90 * 24 * 60 * 60 * 1000,
      ...ctx.storage.kv.get<object>('limits'),
      resolutions: { tasks: { state: ({ incoming, conflict }) => (conflict ? new Rejected('changed meanwhile') : incoming) } },
      // Anyone may write of whom nothing else is said.
      connect: (identity) => {
        const [said] = sql.exec<{ may: 'read' | 'write' | null; membership: string | null }>('select may, membership from access where identity = ?', identity).toArray()
        return !said ? 'write' : said.may && { access: said.may, membership: said.membership ?? undefined }
      },
      check: ({ after }) => {
        if (after?.title === 'secret') return { include: ['alice'] }
      },
      ...(this.mode !== 'none' && { changed: (e: Entry) => this.changed(e) }),
    })
  }
  /** Every statement's cursor is kept for a while, to say how many rows were read and written. */
  private cursors: SqlStorageCursor<any>[] = []
  private count(sql: SqlStorage) {
    const exec = sql.exec.bind(sql)
    sql.exec = ((query: string, ...params: any[]) => {
      const cursor = exec(query, ...params)
      if (this.counting) this.cursors.push(cursor)
      return cursor
    }) as typeof sql.exec
  }
  private counting = false
  changed(e: Entry) {
    this.ctx.storage.sql.exec('insert into told (after, version, changes) values (?, ?, ?)', e.after, e.version, e.changes.length)
    if (this.mode === 'throws') throw new Error('a mistake of the app')
    if (this.mode === 'stops') this.ctx.abort('stopped inside `changed`')
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (!url.pathname.startsWith('/do/')) return this.mofu.fetch(request)
    return Response.json((await this.do(url.pathname.slice(4), await request.json())) ?? null)
  }
  override webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    return this.mofu.webSocketMessage(ws, message)
  }
  override webSocketClose(ws: WebSocket) {
    this.mofu.webSocketClose(ws)
  }
  override alarm() {
    return this.mofu.alarm()
  }

  private async do(what: string, a: { mode?: Mode; limits?: Partial<ActorOptions>; from?: number; rows?: number; size?: number; room?: string; key?: Key; values?: Values; fail?: boolean; times?: number; who?: string; may?: string; membership?: string; then?: 'recheck' | 'fails' | 'stops' }): Promise<unknown> {
    const { sql } = this.ctx.storage
    if (what === 'mode') {
      if (a.mode) this.ctx.storage.kv.put('mode', a.mode)
      if (a.limits) this.ctx.storage.kv.put('limits', a.limits)
      await this.ctx.storage.sync()
      return this.ctx.abort('started again in another mode')
    }
    if (what === 'version') return this.mofu.version
    if (what === 'born') return this.born
    if (what === 'stop') return this.ctx.abort('stopped')
    if (what === 'alarm') return this.mofu.alarm()
    if (what === 'count') {
      const of = (what: 'rowsRead' | 'rowsWritten') => this.cursors.reduce((n, c) => n + c[what], 0)
      const counted = { read: of('rowsRead'), written: of('rowsWritten') }
      this.counting = true
      this.cursors = []
      return counted
    }
    // What someone may do is changed, and in the same transaction a task is made.
    if (what === 'access') {
      this.mofu.transaction(() => {
        sql.exec('insert or replace into access values (?, ?, ?)', a.who!, a.may ?? null, a.membership ?? null)
        this.mofu.insert('tasks', { id: `after ${a.who} ${a.may ?? 'nothing'} ${a.membership ?? ''}`.trim(), title: 'x', state: 'open', votes: 0 })
        if (a.then) this.mofu.recheck(a.who!)
        if (a.then === 'fails') throw new Error('the app throws')
      })
      if (a.then !== 'stops') return
      await this.ctx.storage.sync()
      return this.ctx.abort('stopped once it was kept')
    }
    if (what === 'metadata') return sql.exec('select id, length(_mofu_metadata) as bytes from tasks order by id limit 5').toArray()
    if (what === 'insert') {
      const title = 'x'.repeat(a.size ?? 20)
      return this.mofu.transaction(() => {
        for (let i = 0; i < a.rows!; i++) this.mofu.insert('tasks', { id: `r${(a.from ?? 0) + i}`, title, state: 'open', votes: 0 })
        if (a.fail) throw new Error('the app throws')
      })
    }
    // Lines of a room, numbered on from those it has.
    if (what === 'lines') return this.mofu.transaction(() => {
      for (let i = 0; i < a.rows!; i++) this.mofu.insert('lines', { id: `${a.room}${(a.from ?? 0) + i}`, room: a.room!, body: 'x'.repeat(a.size ?? 20) })
    })
    if (what === 'marks') return this.mofu.transaction(() => {
      for (let i = 0; i < a.rows!; i++) this.mofu.insert('marks', { line: String(a.key![0]), who: `w${(a.from ?? 0) + i}` })
    })
    if (what === 'remove') {
      const began = Date.now()
      this.mofu.delete('lines', a.key!)
      await this.ctx.storage.sync()
      return { ms: Date.now() - began, marks: sql.exec('select count(*) as n from marks').one().n }
    }
    if (what === 'edit') return this.mofu.update('lines', a.key!, a.values!)
    if (what === 'nested') return this.mofu.transaction(() => {
      this.mofu.insert('tasks', { id: 'outer', title: 'outer', state: 'open', votes: 0 })
      // @ts-expect-error its type is refused
      this.mofu.transaction(async () => {
        await null
        this.mofu.insert('tasks', { id: 'inner', title: 'inner', state: 'open', votes: 0 })
      })
    })
    if (what === 'touch') return this.mofu.transaction(() => {
      for (let i = 0; i < a.rows!; i++) this.mofu.update('tasks', [`r${(a.from ?? 0) + i}`], a.values!)
    })
    if (what === 'rewrite') {
      const began = Date.now()
      const { version } = this.mofu
      this.mofu.transaction(() => {
        for (let i = 0; i < a.rows!; i++) this.mofu.update('tasks', [`r${((a.from! + i) * 7919) % a.times!}`], { title: `${version}.${i}`.padEnd(a.size!, 'y') })
      })
      // Every one of them is a change, and they are not in the order they are sent in.
      if (this.mofu.version !== version + a.rows!) throw new Error('not every row was changed')
      return { version: this.mofu.version, ms: Date.now() - began }
    }
    if (what === 'sizes') {
      const of = (table: string, column: string) => (sql.exec('select 1 from sqlite_master where name = ?', table).toArray().length ? sql.exec(`select count(*) as rows, coalesce(sum(length(cast(${column} as blob))), 0) as bytes from ${table}`).one() : { rows: 0, bytes: 0 })
      return { database: sql.databaseSize, copies: of('mofu_copies', 'row'), counted: (this.mofu as any).core.copies.bytes }
    }
    if (what === 'remake') {
      for (let i = 0; i < a.times!; i++) {
        this.mofu.delete('tasks', ['r0'])
        this.mofu.insert('tasks', { id: 'r0', title: 'again', state: 'open', votes: 0 })
      }
      return
    }
    if (what === 'state') {
      return {
        version: this.mofu.version,
        rows: sql.exec('select id, title, state, votes from tasks order by id').toArray(),
        told: sql.exec('select after, version, changes from told order by n').toArray(),
        events: this.mode === 'none' ? 0 : sql.exec('select count(*) as n from mofu_events').one().n,
        alarm: await this.ctx.storage.getAlarm(),
        bytes: sql.databaseSize,
      }
    }
    throw new Error(`there is no ${what}`)
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === '/up') return new Response('yes')
    const actor = env.ACTORS.get(env.ACTORS.idFromName('one'))
    if (url.pathname.startsWith('/do/')) {
      try {
        return await actor.fetch(request)
      } catch (e) {
        return Response.json({ error: String(e) }, { status: 500 })
      }
    }
    // Who asks is in the address, or is the token a client was given: this sign-in takes a name for one.
    const bearer = credentials(request).get('authorization')?.replace(/^Bearer /, '')
    return toActor(request, { actor, identity: url.searchParams.get('as') || bearer || null })
  },
} satisfies ExportedHandler<Env>
