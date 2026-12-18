import { counter, define, resolve, set, synced } from '@mofu-sync/drizzle'
import { yjs } from '@mofu-sync/yjs'
import { eq } from 'drizzle-orm'
import { blob, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { add, arrival, isVisibleTo, memberOf, mofu, reject, routeSync, SyncActor, type Changes } from '../src/index.ts'

// An app's server, written as an app's is. Its Worker has no sign-in: who asks is in the address.

const members = synced(sqliteTable('members', { userId: text('user_id').primaryKey(), role: text().notNull() }))
const tasks = synced(
  sqliteTable('tasks', {
    id: text().primaryKey().$defaultFn(() => 'made by the server'),
    title: text().notNull(),
    due: integer('due_at', { mode: 'timestamp' }),
    labels: text({ mode: 'json' }).$type<string[]>().notNull().default([]),
    done: integer({ mode: 'boolean' }).notNull().default(false),
    votes: integer().notNull().default(0),
    notes: blob().$type<Uint8Array>(),
    size: text().notNull().default('small'),
    tags: text({ mode: 'json' }).$type<(string | number)[]>().notNull().default([]),
  }),
  {
    columnStrategies: {
      done: resolve.any(), votes: counter(), notes: yjs(), size: resolve.latestEdit(), tags: set(),
      // As the app has it: a list, and not the text of one.
      labels: resolve(({ current, incoming }) => [...new Set([...current, ...incoming])].sort()),
    },
  },
)
const log = synced(sqliteTable('log', { id: text().primaryKey(), line: text().notNull() }))
const heard = sqliteTable('heard', { n: integer().primaryKey(), what: text({ mode: 'json' }).notNull() })
const schema = { members, tasks, log, heard }
export const app = define('app', schema)
const { manifest } = app
/** The build before this one: its tasks had no size. */
const before = { ...manifest, tables: manifest.tables.map((t) => ({ ...t, columns: t.columns.filter((c) => c.name !== 'size') })) }

export class AppActor extends SyncActor {
  private born = crypto.randomUUID()
  mofu = mofu(this.ctx, {
    definition: app,
    alsoAccept: [before],
    migrate: async () => {
      for (const s of [
        'create table if not exists members (user_id text primary key not null, role text not null)',
        `create table if not exists tasks (id text primary key not null, title text not null, due_at integer, labels text not null default '[]', done integer not null default 0, votes integer not null default 0, notes blob, size text not null default 'small', tags text not null default '[]')`,
        'create table if not exists log (id text primary key not null, line text not null)',
        'create table if not exists heard (n integer primary key, what text not null)',
      ]) this.ctx.storage.sql.exec(s)
    },
    connect: memberOf(members.userId),
    write: {
      members: 'server',
      log: 'server',
      tasks: ({ identity, before, after, changed }, db) => {
        if (changed.added.votes !== undefined && changed.added.votes > 1) return reject('one vote at a time')
        if (after?.due && after.due.getTime() < 0) return reject('a date that is past')
        if (after?.title === 'who am I') return { values: { title: db.select().from(members).where(eq(members.userId, identity)).get()!.role } }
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
      this.mofu.db.insert(heard).values({ what: { kind: c.kind, title: c.row.title, due: c.row.due instanceof Date, was: c.kind === 'update' ? c.was : null } }).run()
      if (c.kind === 'update' && c.was.done === false) this.mofu.broadcast({ finished: c.row.id })
    }
  }

  async run(what: string, a: any): Promise<unknown> {
    const { db } = this.mofu
    if (what === 'born') return this.born
    if (what === 'join') return this.mofu.insert(members, { userId: a.who, role: a.role ?? 'member' })
    if (what === 'leave') return this.mofu.delete(members, { userId: a.who })
    if (what === 'insert') return this.mofu.insert(tasks, { title: a.title, due: new Date(1000) }, a.visibility)
    if (what === 'update') return this.mofu.update(tasks, { id: a.id }, { done: true, votes: add(2), labels: ['b', 'a'] })
    if (what === 'tag') return this.mofu.update(tasks, { id: a.id }, { tags: a.tags })
    if (what === 'reset') return this.mofu.reset(tasks, { id: a.id }, { votes: 0 })
    if (what === 'db') return void db.insert(tasks as never)
    if (what === 'no key') return this.mofu.delete(tasks, { title: 'x' })
    if (what === 'tasks') return db.select().from(tasks).orderBy(arrival(tasks)).all().map((t) => ({ ...t, due: t.due?.getTime() ?? null, notes: t.notes && [...t.notes] }))
    if (what === 'seen by') return db.select({ id: tasks.id, seen: isVisibleTo(tasks, a.who), arrival: arrival(tasks) }).from(tasks).orderBy(arrival(tasks)).all()
    if (what === 'heard') return db.select().from(heard).all().map((h) => h.what)
    if (what === 'stored') return { tables: this.ctx.storage.sql.exec(`select name from sqlite_master where type = 'table' and name not like '\\_cf%' escape '\\'`).toArray().map((t) => t.name), kv: [...this.ctx.storage.kv.list()].map(([k]) => k) }
    if (what === 'destroy') return this.destroy()
    if (what === 'stop') return this.ctx.abort('stopped')
    throw new Error(`there is no ${what}`)
  }
}

type Env = { APPS: DurableObjectNamespace<AppActor> }
export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === '/up') return new Response('yes')
    if (!url.pathname.startsWith('/do/')) return routeSync(request, { actors: { app: env.APPS }, identity: url.searchParams.get('as'), origins: ['https://friend.example'] })
    try {
      return Response.json((await env.APPS.getByName('one').run(decodeURIComponent(url.pathname.slice(4)), await request.json())) ?? null)
    } catch (e) {
      return Response.json({ error: String(e) })
    }
  },
} satisfies ExportedHandler<Env>
