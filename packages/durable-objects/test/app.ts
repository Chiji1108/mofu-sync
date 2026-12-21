import { yjs } from '@mofu-sync/yjs'
import { DurableObject } from 'cloudflare:workers'
import {
  actor,
  add,
  arrival,
  isVisibleTo,
  memberOf,
  resolve,
  reject,
  routeSync,
  SyncActor,
  type Changes,
  type Stream,
} from '../src/index.ts'
import { app, log, members, tasks } from './generated.ts'

const { manifest } = app.definition
/** The build before this one: its tasks had no size. */
const before = { ...manifest, tables: manifest.tables.map((t) => ({ ...t, columns: t.columns.filter((c) => c.name !== 'size') })) }

/** What stands for a stream of K2, which nothing on this machine is: it keeps what it is sent, all of a call or none, and can be made to fail. */
export class TestStream extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.storage.sql.exec('create table if not exists records (n integer primary key, call integer not null, record text not null)')
  }
  /** As K2 answers: a call that is refused does not throw, and says whether the same may be sent again. Its codes and its limits are K2's. */
  send(records: Parameters<Stream['send']>[0]): Awaited<ReturnType<Stream['send']>> {
    const how = this.ctx.storage.kv.get<string>('fails')
    const no = (code: number, message: string, retryable = false) => ({
      success: false as const,
      error: { code, message, retryable },
    })
    if (how === 'unreachable') throw new Error('the stream cannot be reached')
    if (how === 'unavailable') return no(10211, 'K2 is temporarily unavailable', true)
    if (how === 'disabled') return no(10200, 'The stream does not exist, or the input is not enabled')
    if (records.some((r) => r.content.byteLength > 1_000_000)) return no(10207, 'A record exceeds 1 MB')
    if (records.reduce((n, r) => n + r.content.byteLength, 0) > 5_000_000) return no(10206, 'The request exceeds 5 MB')
    const call = (this.ctx.storage.kv.get<number>('calls') ?? 0) + 1
    this.ctx.storage.kv.put('calls', call)
    for (const r of records)
      this.ctx.storage.sql.exec('insert into records (call, record) values (?, ?)', call, new TextDecoder().decode(r.content))
    // Everything is stored, and the answer says that it may not be.
    if (how === 'unknown') return no(10212, 'K2 could not append the batch')
    return { success: true }
  }
  run(what: string, a: { how?: string }): unknown {
    if (what === 'fails') return a.how ? this.ctx.storage.kv.put('fails', a.how) : void this.ctx.storage.kv.delete('fails')
    if (what === 'read')
      return this.ctx.storage.sql
        .exec<{ call: number; record: string }>('select call, record from records order by n')
        .toArray()
        .map((r) => ({ call: r.call, ...JSON.parse(r.record) }))
    throw new Error(`there is no ${what}`)
  }
}

export class AppActor extends SyncActor {
  private born = crypto.randomUUID()
  mofu = actor(this.ctx, app, {
    initialize: (sql) => {
      sql.exec('create table if not exists heard (n integer primary key, what text not null)')
    },
    formats: [yjs()],
    resolutions: {
      tasks: {
        done: resolve.any(),
        size: resolve.latestEdit(),
        labels: ({ current, incoming }) =>
          JSON.stringify([...new Set<string>([...JSON.parse(current), ...JSON.parse(incoming)])].sort()),
      },
    },
    // The members and the tasks, without a document nobody outside asks for. The table `log` is not told.
    downstream: {
      stream: { send: (records) => (this.env as Env).STREAM.getByName('one').send(records) },
      tables: { members: true, tasks: { without: ['notes', 'due_at'] } },
    },
    alsoAccept: [before],
    connect: memberOf(members.c.user_id),
    writes: {
      members: 'server',
      log: 'server',
      tasks: ({ identity, before, after, changed }, db) => {
        if (changed.added.votes !== undefined && changed.added.votes > 1) return reject('one vote at a time')
        if (after?.due_at && after.due_at < 0) return reject('a date that is past')
        if (after?.title === 'who am I') return { values: { title: db.from(members).where({ user_id: identity }).first()!.role } }
        if (!before && after?.title.startsWith('secret')) return { visibleTo: [identity] }
        if (!before && after?.title.startsWith('not for bob')) return { hiddenFrom: ['bob'] }
      },
    },
    relay: {
      presence: (_, value) => (value === 'rude' ? reject('no') : { hiddenFrom: value === 'quiet' ? ['bob'] : [] }),
    },
    onChange: ({ changes }) => this.note({ version: 0, late: false, changes }),
  })
  private note({ changes }: Changes<typeof app>) {
    for (const c of changes) {
      if (c.table !== 'tasks') continue
      this.ctx.storage.sql.exec(
        'insert into heard(what) values(?)',
        JSON.stringify({
          kind: c.kind,
          title: c.row.title,
          due: typeof c.row.due_at === 'number',
          was: c.kind === 'update' ? c.was : null,
        }),
      )
      if (c.kind === 'update' && c.was.done === false) this.mofu.broadcast({ finished: c.row.id })
    }
  }

  async run(what: string, a: any): Promise<unknown> {
    const { db } = this.mofu
    if (what === 'born') return this.born
    if (what === 'join') return this.mofu.insert(members, { user_id: a.who, role: a.role ?? 'member' })
    if (what === 'leave') return this.mofu.delete(members, { user_id: a.who })
    if (what === 'insert')
      return this.mofu.insert(tasks, { id: a.id ?? 'made by the server', title: a.title, due_at: 1 }, a.visibility)
    if (what === 'update')
      return this.mofu.update(tasks, { id: a.id }, { done: true, votes: add(2), labels: JSON.stringify(['b', 'a']) })
    if (what === 'votes') return this.mofu.update(tasks, { id: a.id }, { votes: a.votes })
    if (what === 'tag') return this.mofu.update(tasks, { id: a.id }, { tags: a.tags })
    if (what === 'fields') return this.mofu.update(tasks, { id: a.id }, { fields: a.fields })
    if (what === 'reset') return this.mofu.reset(tasks, { id: a.id }, { votes: 0 })
    if (what === 'db') return 'insert' in db
    if (what === 'task window') {
      const query = db.from(tasks).orderBy(arrival(tasks).asc()).limit(a.limit, a.offset)
      return { first: query.first()?.id ?? null, ids: query.all().map((row) => row.id), count: query.count() }
    }
    // @ts-expect-error Check the runtime validation for an invalid key too.
    if (what === 'no key') return this.mofu.delete(tasks, { title: 'x' })
    if (what === 'tasks')
      return db
        .from(tasks)
        .orderBy(arrival(tasks).asc())
        .all()
        .map(({ due_at, labels, ...t }) => ({
          ...t,
          due: due_at === null ? null : due_at * 1000,
          labels: JSON.parse(labels),
          notes: t.notes && [...t.notes],
        }))
    if (what === 'seen by') {
      const seen = new Set(
        db
          .from(tasks)
          .where(isVisibleTo(tasks, a.who))
          .all()
          .map((t) => t.id),
      )
      return db
        .from(tasks)
        .orderBy(arrival(tasks).asc())
        .entries()
        .map(({ row, arrival }) => ({ id: row.id, arrival, seen: seen.has(row.id) }))
    }
    if (what === 'heard')
      return this.ctx.storage.sql
        .exec<{ what: string }>('select what from heard order by n')
        .toArray()
        .map((h) => JSON.parse(h.what))
    if (what === 'stored')
      return {
        tables: this.ctx.storage.sql
          .exec(`select name from sqlite_master where type = 'table' and name not like '\\_cf%' escape '\\'`)
          .toArray()
          .map((t) => t.name),
        kv: [...this.ctx.storage.kv.list()].map(([k]) => k),
      }
    if (what === 'destroy') return this.destroy()
    if (what === 'republish') return this.republish()
    if (what === 'log') return this.mofu.insert(log, { id: a.id, line: 'x' })
    if (what === 'remove') return this.mofu.delete(tasks, { id: a.id })
    if (what === 'stop') return this.ctx.abort('stopped')
    throw new Error(`there is no ${what}`)
  }
}

type Env = { APPS: DurableObjectNamespace<AppActor>; STREAM: DurableObjectNamespace<TestStream> }
export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === '/up') return new Response('yes')
    if (url.pathname.startsWith('/stream/'))
      return Response.json(
        (await (env.STREAM.getByName('one') as unknown as { run(what: string, a: object): Promise<unknown> }).run(
          url.pathname.slice(8),
          await request.json(),
        )) ?? null,
      )
    if (!url.pathname.startsWith('/do/'))
      return routeSync(request, {
        actors: { app: env.APPS },
        identity: url.searchParams.get('as'),
        origins: ['https://friend.example'],
      })
    try {
      return Response.json(
        (await env.APPS.getByName('one').run(decodeURIComponent(url.pathname.slice(4)), await request.json())) ?? null,
      )
    } catch (e) {
      return Response.json({ error: String(e) })
    }
  },
} satisfies ExportedHandler<Env>
