import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { mofu, type Files } from '@mofu-sync/client'
import { yjs } from '@mofu-sync/yjs'
import { nodeDatabase } from '../../../../packages/client/test/node.ts'
import { until } from '../../../../packages/durable-objects/test/host.ts'
import * as schema from '../src/schema.ts'
import { person, workspace } from '../src/sync.gen.ts'
import { worker } from './worker.ts'

// The example's own Worker, as `pnpm dev` runs it: people sign up with Better Auth, a workspace is made and listed in D1, its
// actors sync, and files go to R2. The devices are the client on Node's SQLite, with the app's tables and a token for a cookie.
// No screen is here: those are in `browser.test.ts`, where who is signed in is said in the address.

// Node has no window to hear of a network.
const window = new EventTarget()
Object.assign(globalThis, { addEventListener: window.addEventListener.bind(window), removeEventListener: window.removeEventListener.bind(window), dispatchEvent: window.dispatchEvent.bind(window) })

const tables = readFileSync(new URL('../drizzle/0000_init.sql', import.meta.url), 'utf8').split('--> statement-breakpoint')

/** A device's files, in memory. */
class Store implements Files {
  kept = new Map<string, Blob>()
  async write(id: string, file: Blob) { this.kept.set(id, file) }
  async read(id: string) { return this.kept.get(id) ?? null }
  async remove(id: string) { this.kept.delete(id) }
  async list() { return [...this.kept].map(([id, file]) => ({ id, size: file.size, read: new Date(0) })) }
}

const start = async (t: { after(fn: () => unknown): void }) => {
  const server = await worker()
  const at = `http://${server.at}`
  const open: { close(): void }[] = []
  t.after(async () => {
    for (const sync of open) sync.close()
    await server.stop()
  })
  /** Someone signs up, and a device of theirs is opened: what the server knows them by, what it lets them in by, and the app. */
  const person_ = async (name: string) => {
    // A password of this run alone, for an account on this machine.
    const up = await fetch(`${at}/api/auth/sign-up/email`, { method: 'POST', headers: { 'content-type': 'application/json', origin: at }, body: JSON.stringify({ name, email: `${name}@example.test`, password: crypto.randomUUID() }) })
    assert.equal(up.status, 200)
    const { user } = (await up.json()) as { user: { id: string } }
    const token = up.headers.get('set-auth-token')!
    const ask = (path: string, method = 'GET') => fetch(`${at}${path}`, { method, headers: { authorization: `Bearer ${token}` } })
    const db = new DatabaseSync(':memory:')
    for (const statement of tables) db.exec(statement)
    const heard = new Set<() => void>()
    const { transaction } = nodeDatabase(() => db)
    const written = () => db.prepare('select total_changes() as n').get()!.n
    const sync = await mofu({
      identity: user.id, schema, definitions: [workspace, person], server: `${at}/sync`, formats: [yjs()], attachments: new Store(), token: async () => token,
      database: {
        // What was written is said, as a package for an app's SQLite says it.
        transaction: async (body) => {
          const before = written()
          const made = await transaction(body)
          if (written() !== before) for (const l of heard) setImmediate(l)
          return made
        },
        committed: (l) => (heard.add(l), () => void heard.delete(l)), alone: (run) => run(),
      },
    }, { timing: { linger: 0, look: 100 } })
    open.push(sync as unknown as { close(): void })
    /** The app writes, and its database says that it has. */
    const write = (sql: string, ...values: (string | number | null)[]) => (db.prepare(sql).run(...values), heard.forEach((l) => l()))
    const rows = (sql: string) => db.prepare(sql).all().map((r) => ({ ...r })) as Record<string, any>[]
    const actor = (id: string) => sync.actor(workspace, id)
    return { id: user.id, ask, sync, write, rows, actor, synced: async (id: string) => (actor(id).hold(), until(`${name} is synced`, () => actor(id).connection.current === 'synced')) }
  }
  return { at, person: person_ }
}

test('signed up, someone makes a workspace, invites another, and what one writes the other has: a task, and a file', { timeout: 100_000 }, async (t) => {
  const s = await start(t)
  // Nobody signed in is nobody: nothing is made, and no socket is let in.
  assert.equal((await fetch(`${s.at}/workspaces`, { method: 'POST' })).status, 401)
  const [alice, bob] = [await s.person('alice'), await s.person('bob')]
  const made = await alice.ask('/workspaces', 'POST')
  assert.equal(made.status, 200)
  const { id } = (await made.json()) as { id: string }

  // Its owner is let in and has what it was made with. Whoever is not in it is not.
  await alice.synced(id)
  assert.deepEqual(alice.rows('select userId, role from members'), [{ userId: alice.id, role: 'owner' }])
  assert.equal(alice.rows('select id from channels').length, 1)
  bob.actor(id).hold()
  await until('bob is told he has no access', () => bob.actor(id).connection.current === 'noAccess')

  // Only the owner invites. Invited, he is let in at his next try.
  assert.equal((await bob.ask(`/workspaces/${id}/members/${bob.id}`, 'PUT')).status, 403)
  assert.equal((await alice.ask(`/workspaces/${id}/members/${bob.id}`, 'PUT')).status, 204)
  bob.actor(id).retry()
  await until('bob is synced', () => bob.actor(id).connection.current === 'synced')
  await until('alice sees him', () => alice.rows('select 1 from members').length === 2)

  // A task of hers, given to him, is in the workspace on his device, and among his own tasks, which his own actor keeps.
  alice.write(`insert into tasks (workspace, id, title, assignee) values (?, 't1', 'Ship it', ?)`, id, bob.id)
  await alice.actor(id).waitForPendingWrites()
  await until('bob has the task', () => bob.rows(`select 1 from tasks where id = 't1'`).length === 1)
  bob.sync.actor(person, bob.id).hold()
  await until('it is among his own', () => bob.rows('select title from my_tasks').some((r) => r.title === 'Ship it'))

  // A file with a message: its bytes go to the bucket in parts, and he reads them from there.
  const bytes = Uint8Array.from({ length: 9 * 1024 ** 2 }, (_, i) => (i * 7 + (i >> 8)) % 251)
  const [{ id: channel }] = alice.rows('select id from channels') as [{ id: string }]
  const reference = await alice.actor(id).attachments.create(new File([bytes], 'a.png', { type: 'image/png' }), { meta: { width: 3 } })
  alice.write(`insert into messages (workspace, id, channelId, author, body) values (?, 'm1', ?, ?, 'look')`, id, channel, alice.id)
  alice.write(`insert into files (workspace, id, messageId, kind, file) values (?, 'f1', 'm1', 'image', ?)`, id, JSON.stringify(reference))
  await alice.actor(id).waitForPendingWrites()
  const got = await bob.actor(id).attachments.download(reference)
  assert.deepEqual([got.type, got.size], ['image/png', bytes.length])
  assert.deepEqual(new Uint8Array(await got.arrayBuffer()), bytes)

  // Removed, he is told so, and is sent nothing more.
  assert.equal((await alice.ask(`/workspaces/${id}/members/${bob.id}`, 'DELETE')).status, 204)
  await until('bob is told he has no access', () => bob.actor(id).connection.current === 'noAccess')
  // A search of the workspace is its members' alone.
  assert.equal((await bob.ask(`/workspaces/${id}/search?q=look`)).status, 403)
  assert.deepEqual(((await (await alice.ask(`/workspaces/${id}/search?q=look`)).json()) as { id: string }[]).map((m) => m.id), ['m1'])
})
