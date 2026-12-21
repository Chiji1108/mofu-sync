import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as Y from 'yjs'
import { digest, type Manifest } from '@mofu-sync/definition'
import { toBase64 } from '@mofu-sync/definition/merge'
import type { Changes, FromDevice, Operation, Said, Values } from '@mofu-sync/server'
import { encoder } from '@mofu-sync/definition/wire'
import { Host, heard, hex, until } from './host.ts'

// An app's server in workerd, through what an app is given: its rows as the generated ORM has them, its checks, its members.

const all: Host[] = []
const world = async () => {
  const w = new Host(mkdtempSync(join(tmpdir(), 'mofu-')), {
    entry: new URL('./app.ts', import.meta.url).pathname,
    actors: { APPS: 'AppActor', STREAM: 'TestStream' },
    flags: ['nodejs_compat'],
  })
  all.push(w)
  return w.start()
}
after(async () => {
  for (const w of all) {
    await w.stop()
    rmSync(w.folder, { recursive: true })
  }
})

const value = (name: string, type: 'text' | 'integer' = 'text', nullable = false) => ({
  name,
  type,
  nullable,
  representation: 'value' as const,
})
const manifest: Manifest = {
  actor: 'app',
  tables: [
    { name: 'members', key: ['user_id'], paged: false, columns: [value('user_id'), value('role')] },
    {
      name: 'tasks',
      key: ['id'],
      paged: false,
      columns: [
        value('id'),
        value('title'),
        value('due_at', 'integer', true),
        value('labels'),
        value('done', 'integer'),
        { ...value('votes', 'integer'), representation: 'counter' },
        { name: 'notes', type: 'blob', nullable: true, representation: 'payload', format: 'yjs' },
        value('size'),
        { ...value('tags'), representation: 'set' },
        { ...value('fields'), representation: 'map' },
      ],
    },
    { name: 'log', key: ['id'], paged: false, columns: [value('id'), value('line')] },
  ],
}
const wire = encoder(manifest)
const older = (without: string): Manifest => ({
  ...manifest,
  tables: manifest.tables.map((t) => ({ ...t, columns: t.columns.filter((c) => c.name !== without) })),
})

/** A socket, and what is heard on it. */
class Line {
  heard: any[] = []
  closed = false
  private ws!: WebSocket
  seq = 0
  private host: Host
  private who: string
  constructor(host: Host, who: string) {
    this.host = host
    this.who = who
  }
  async open(client = this.who, contract = digest(manifest), kind = 'app') {
    const ws = (this.ws = new WebSocket(`ws://${this.host.at}/sync/${kind}/one${this.who && `?as=${this.who}`}`))
    ws.binaryType = 'arraybuffer'
    ws.addEventListener('message', (e) => this.heard.push(heard(e)))
    ws.addEventListener('close', () => (this.closed = true))
    await new Promise((open, no) => (ws.addEventListener('open', open), ws.addEventListener('error', no)))
    this.send({ type: 'hello', contract, client, account: this.who, actor: null, cursor: null, syncedIdentity: null })
    await until('it is answered', () => this.heard.length > 0)
    return this
  }
  send(m: FromDevice) {
    this.ws.send(wire.fromDevice(m))
  }
  close() {
    this.ws.close()
  }
  /** One operation as a batch, and the result of it. */
  async push(op: object): Promise<string[]> {
    const seq = ++this.seq
    this.send({ type: 'push', batch: seq, ops: [{ table: 'tasks', gen: 'a0', ...op, seq } as Operation] })
    const of = () => (this.heard as Changes[]).find((m) => m.batch?.number === seq && m.results?.length)
    await until('the batch is answered', () => !!of())
    return of()!.results![0]!.slice(1) as string[]
  }
  insert(id: string, values: Values, gen = hex(id)) {
    return this.push({
      kind: 'insert',
      key: [id],
      gen,
      values: { id, due_at: null, labels: '[]', done: 0, votes: 0, notes: null, ...values },
      seen: 0,
    })
  }
  get rows() {
    return this.heard.flatMap((m: Changes) => (m.type === 'changes' ? m.changes : []))
  }
  get said(): Said[] {
    return this.heard.filter((m) => m.type === 'said')
  }
}
const notes = (line: string) => {
  const doc = new Y.Doc()
  doc.getText().insert(0, line)
  return toBase64(Y.encodeStateAsUpdate(doc))
}

test('rows are to the app what the generated ORM says they are, in its checks, in what it is told and in what it writes', async () => {
  const w = await world()
  await w.tell('join', { who: 'alice', role: 'owner' })
  const a = await new Line(w, 'alice').open()
  assert.deepEqual(await a.insert('t', { title: 'who am I', due_at: 5, labels: '["b"]', notes: notes('one') }), ['applied'])
  const [t] = await w.tell('tasks')
  assert.deepEqual(
    { ...t, notes: undefined },
    {
      id: 't',
      title: 'owner',
      due: 5000,
      labels: ['b'],
      done: false,
      votes: 0,
      size: 'small',
      tags: [],
      fields: {},
      notes: undefined,
    },
  )
  // A resolution of the app's own merges two lists stored as JSON.
  await a.push({
    kind: 'update',
    key: ['t'],
    gen: hex('t'),
    values: { labels: { value: '["a"]', base: 0 } },
    payloads: { notes: { payload: notes('two') } },
  })
  const [after] = await w.tell('tasks')
  assert.deepEqual(after.labels, ['a', 'b'])
  const doc = new Y.Doc()
  Y.applyUpdate(doc, Uint8Array.from(after.notes))
  assert.ok(doc.getText().toString().includes('one') && doc.getText().toString().includes('two'))
  assert.deepEqual(await a.push({ kind: 'update', key: ['t'], gen: hex('t'), amounts: { votes: { amount: 2 } } }), [
    'rejected',
    'one vote at a time',
  ])
  assert.deepEqual(await a.push({ kind: 'update', key: ['t'], gen: hex('t'), values: { due_at: { value: -1, base: 0 } } }), [
    'rejected',
    'a date that is past',
  ])
  // An integer is one a double holds exactly: the first that is not is refused, and not rounded.
  assert.deepEqual(await a.push({ kind: 'update', key: ['t'], gen: hex('t'), values: { due_at: { value: 2 ** 53, base: 0 } } }), [
    'rejected',
    'not a value of this column',
  ])
  assert.deepEqual(
    await a.push({
      kind: 'update',
      key: ['t'],
      gen: hex('t'),
      payloads: { notes: { payload: toBase64(Uint8Array.of(255, 255, 1)) } },
    }),
    ['rejected', 'not a document in the format "yjs"'],
  )
  assert.deepEqual(await a.push({ kind: 'insert', table: 'log', key: ['l'], values: { id: 'l', line: 'x' }, seen: 0 }), [
    'rejected',
    'only the server writes this',
  ])

  // The server's own: a default made in code, one of the table's, and an amount.
  await w.tell('insert', { title: 'From the server' })
  await w.tell('update', { id: 'made by the server' })
  await w.tell('reset', { id: 'made by the server' })
  assert.deepEqual((await w.tell('tasks'))[1], {
    id: 'made by the server',
    title: 'From the server',
    due: 1000,
    labels: ['b', 'a'],
    done: true,
    votes: 0,
    notes: null,
    size: 'small',
    tags: [],
    fields: {},
  })
  await until('the device has all of it', () => a.rows.some((c) => c.kind === 'update' && c.values.votes === 0))
  assert.deepEqual(
    a.rows.filter((c) => c.key[0] === 'made by the server').map((c) => c.kind !== 'delete' && c.values),
    [
      {
        id: 'made by the server',
        title: 'From the server',
        due_at: 1,
        labels: '[]',
        done: 0,
        votes: 0,
        notes: null,
        size: 'small',
        tags: '[]',
        fields: '{}',
      },
      { done: 1, votes: 2, labels: '["b","a"]' },
      { votes: 0 },
    ],
  )
  await until('it is cheered', () => a.said.length > 0)
  assert.deepEqual(a.said, [{ type: 'said', identity: null, event: { finished: 'made by the server' } }])
  const heard = await w.tell('heard')
  assert.deepEqual(heard.slice(0, 1), [{ kind: 'insert', title: 'owner', due: true, was: null }])
  assert.deepEqual(heard[3].was, { done: false, votes: 0, labels: '[]' })

  assert.equal(await w.tell('db'), false)
  assert.match((await w.tell('no key')).error, /by its key: id/)
})

test('of two edits in conflict the one made later stands, by the clocks of the devices, in whatever order they arrive', async () => {
  const w = await world()
  await w.tell('join', { who: 'alice', role: 'owner' })
  const a = await new Line(w, 'alice').open()
  const now = Date.now()
  const size = (value: string, ago: number) =>
    a.push({ kind: 'update', key: ['t'], gen: hex('t'), at: now - ago, values: { size: { value, base: 0 } } })
  assert.deepEqual(
    await a.push({
      kind: 'insert',
      key: ['t'],
      gen: hex('t'),
      at: now - 30_000,
      values: { id: 't', title: 'x', due_at: null, labels: '[]', done: 0, votes: 0, notes: null },
      seen: 0,
    }),
    ['applied'],
  )
  // Neither had seen what the row held: each is in conflict with it.
  assert.deepEqual(await size('large', 10_000), ['applied'])
  assert.deepEqual(await size('medium', 20_000), ['rejected', 'it was edited later'])
  assert.equal((await w.tell('tasks'))[0].size, 'large')
  assert.deepEqual(await size('medium', 5_000), ['applied'])
  // A clock that runs an hour fast is taken to say now: it does not stand against an edit made after it.
  assert.deepEqual(await size('huge', -3_600_000), ['applied'])
  assert.deepEqual(await size('tiny', now - Date.now()), ['applied'])
  assert.equal((await w.tell('tasks'))[0].size, 'tiny')
  assert.deepEqual(
    await a.push({ kind: 'update', key: ['t'], gen: hex('t'), at: 2 ** 60, values: { size: { value: 'x', base: 0 } } }),
    ['rejected', 'an integer outside the range of a synced integer'],
  )
})

test('a set takes what each write put in and took out, whoever wrote it, and the app writes it whole', async () => {
  const w = await world()
  await w.tell('join', { who: 'alice', role: 'owner' })
  const a = await new Line(w, 'alice').open()
  const put = (added: unknown[], removed: unknown[] = []) =>
    a.push({ kind: 'update', key: ['t'], gen: hex('t'), elements: { tags: { added, removed } } })
  assert.deepEqual(await a.insert('t', { title: 'x', tags: '["a"]' }), ['applied'])
  // Neither write knew of the other: nothing is in conflict, and both stand.
  assert.deepEqual(await put(['b', 1]), ['applied'])
  assert.deepEqual(await put(['c'], ['a']), ['applied'])
  assert.deepEqual((await w.tell('tasks'))[0].tags, ['b', 1, 'c'])
  // The app's own write is of the whole: what it leaves out is taken out, and the devices are sent the set as it then is.
  await w.tell('tag', { id: 't', tags: ['c', 'd'] })
  assert.deepEqual((await w.tell('tasks'))[0].tags, ['c', 'd'])
  await until('the device has it', () => a.rows.some((c) => c.kind === 'update' && c.values.tags === '["c","d"]'))
  // A text and a number are two elements, and what is no set is refused.
  assert.deepEqual(await put([1, '1']), ['applied'])
  assert.deepEqual((await w.tell('tasks'))[0].tags, ['c', 'd', 1, '1'])
  assert.deepEqual(await put([null]), ['rejected', 'not elements of a set'])
  assert.deepEqual(await a.push({ kind: 'update', key: ['t'], gen: hex('t'), values: { tags: { value: '["x"]', base: 0 } } }), [
    'rejected',
    'not a value of this column',
  ])
  assert.deepEqual(await a.insert('u', { title: 'x', tags: '["a","a"]' }), ['rejected', 'not values of this table'])
  assert.match((await w.tell('tag', { id: 't', tags: ['a', 'a'] })).error, /is a set/)
  // A counter is added to, and not set: the server is told so, by the column's name.
  assert.match((await w.tell('votes', { id: 't', votes: 5 })).error, /"votes" is a counter/)
})

test('a map takes the keys each write set and removed, whoever wrote it, and the app writes it whole', async () => {
  const w = await world()
  await w.tell('join', { who: 'alice', role: 'owner' })
  const a = await new Line(w, 'alice').open()
  const put = (set: Record<string, unknown>, removed: string[] = []) =>
    a.push({ kind: 'update', key: ['t'], gen: hex('t'), entries: { fields: { set, removed } } })
  const fields = async () => (await w.tell('tasks'))[0].fields
  assert.deepEqual(await a.insert('t', { title: 'x', fields: '{"a":1}' }), ['applied'])
  // Neither write knew of the other: nothing is in conflict, and both stand. Of one key the write that arrives last stands.
  assert.deepEqual(await put({ b: 'x', c: true }), ['applied'])
  assert.deepEqual(await put({ b: 'y', d: null, e: 0.5 }, ['a']), ['applied'])
  assert.deepEqual(await fields(), { b: 'y', c: true, d: null, e: 0.5 })
  // The app's own write is of the whole: the keys it leaves out are removed, and the devices are sent the map as it then is.
  await w.tell('fields', { id: 't', fields: { c: 1, z: false } })
  assert.deepEqual(await fields(), { c: 1, z: false })
  await until('the device has it', () => a.rows.some((c) => c.kind === 'update' && c.values.fields === '{"c":1,"z":false}'))
  // What is no entry of a map is refused, and a write of the whole column is no write of a map.
  assert.deepEqual(await put({ n: NaN }), ['rejected', 'not entries of a map'])
  assert.deepEqual(await a.push({ kind: 'update', key: ['t'], gen: hex('t'), values: { fields: { value: '{"x":1}', base: 0 } } }), [
    'rejected',
    'not a value of this column',
  ])
  assert.deepEqual(await a.insert('u', { title: 'x', fields: '[1]' }), ['rejected', 'not values of this table'])
  assert.match((await w.tell('fields', { id: 't', fields: { a: { b: 1 } } })).error, /is a map/)
})

test("the writes of one transaction of the app's are applied all or none, over a socket", async () => {
  const w = await world()
  await w.tell('join', { who: 'alice', role: 'owner' })
  const a = await new Line(w, 'alice').open()
  const made = (id: string) => ({
    table: 'tasks',
    kind: 'insert',
    key: [id],
    gen: hex(id),
    values: { id, title: id, due_at: null, labels: '[]', fields: '{}', done: 0, votes: 0, notes: null },
    seen: 0,
  })
  const batch = async (ops: object[]) => {
    const ofs = ops.map((op) => ({ ...op, seq: ++a.seq }))
    a.send({ type: 'push', batch: a.seq, ops: ofs as Operation[] })
    const of = () => (a.heard as Changes[]).find((m) => m.batch?.number === a.seq && m.results?.length)
    await until('the batch is answered', () => !!of())
    return of()!.results!.map((r) => r.slice(1))
  }
  const titles = async () => (await w.tell('tasks')).map((t: { id: string }) => t.id).sort()
  // The second writes to a row that is not there: neither it nor the row made with it is applied, and the write beside them is.
  const why = 'another write of its transaction was not applied'
  assert.deepEqual(
    await batch([
      { ...made('p'), atomic: 1 },
      { table: 'tasks', kind: 'delete', key: ['none'], gen: hex('none'), atomic: 1 },
      made('q'),
    ]),
    [['rejected', why], ['gone'], ['applied']],
  )
  assert.deepEqual(await titles(), ['q'])
  // Where each is applied, all are.
  assert.deepEqual(
    await batch([
      { ...made('r'), atomic: 4 },
      { ...made('s'), atomic: 4 },
    ]),
    [['applied'], ['applied']],
  )
  assert.deepEqual(await titles(), ['q', 'r', 's'])
})

test('whoever has a row among the members is let in, for as long as it is there, and one let in again is another member', async () => {
  const w = await world()
  await w.tell('join', { who: 'alice' })
  const no = await new Line(w, 'bob').open()
  assert.deepEqual(no.heard, [{ type: 'refused', reason: 'refused' }])
  await w.tell('join', { who: 'bob' })
  const b = await new Line(w, 'bob').open()
  assert.equal(b.heard[0].type, 'welcome')
  await w.tell('leave', { who: 'bob' })
  await w.tell('insert', { title: 'After he left' })
  await until('he is told', () => b.closed)
  assert.deepEqual(b.heard.at(-1), { type: 'refused', reason: 'refused' })
  assert.ok(!JSON.stringify(b.heard).includes('After he left'))
  await w.tell('join', { who: 'bob' })
  const again = await new Line(w, 'bob').open()
  assert.notEqual(again.heard[0].identity, b.heard[0].identity)
})

test('actor first() respects a zero limit and the offset of a nonempty window', async () => {
  const w = await world()
  await w.tell('insert', { id: 'a', title: 'first' })
  await w.tell('insert', { id: 'b', title: 'second' })
  assert.deepEqual(await w.tell('task window', { limit: 0 }), { first: null, ids: [], count: 0 })
  assert.deepEqual(await w.tell('task window', { limit: 0, offset: 1 }), { first: null, ids: [], count: 0 })
  assert.deepEqual(await w.tell('task window', { limit: 2, offset: 1 }), { first: 'b', ids: ['b'], count: 1 })
})

test("whom a row is for is said by the check or the server, and the app's own queries can ask it", async () => {
  const w = await world()
  for (const who of ['alice', 'bob']) await w.tell('join', { who })
  const [a, b] = [await new Line(w, 'alice').open(), await new Line(w, 'bob').open()]
  await a.insert('1', { title: 'secret' })
  await a.insert('2', { title: 'not for bob' })
  await a.insert('3', { title: 'for all' })
  await until('bob has what is for him', () => b.rows.some((c) => c.key[0] === '3'))
  assert.deepEqual(
    b.rows.filter((c) => c.table === 'tasks').map((c) => c.key[0]),
    ['3'],
  )
  const seen = async (who: string) => (await w.tell('seen by', { who })).map((r: { seen: boolean }) => r.seen)
  assert.deepEqual(
    [await seen('alice'), await seen('bob'), await seen('carol')],
    [
      [true, true, true],
      [false, false, true],
      [false, true, true],
    ],
  )
  const arrivals = (await w.tell('seen by', { who: 'alice' })).map((r: { arrival: number }) => r.arrival)
  assert.deepEqual(
    arrivals,
    arrivals.toSorted((x: number, y: number) => x - y),
  )
})

test('who is here is relayed and not stored, through a sleep of the actor too, and is gone with the socket', async () => {
  const w = await world()
  for (const who of ['alice', 'bob']) await w.tell('join', { who })
  const [a, b] = [await new Line(w, 'alice').open(), await new Line(w, 'bob').open()]
  a.send({ type: 'say', speaker: 0, presence: 'here' })
  await until('bob hears', () => b.said.length === 1)
  a.send({ type: 'say', speaker: 0, presence: 'rude' })
  a.send({ type: 'say', speaker: 0, presence: 'quiet' })
  await until('it is gone for bob', () => b.said.length === 2)
  assert.deepEqual(
    b.said.map((m) => ('presence' in m ? m.presence : undefined)),
    ['here', null],
  )
  a.send({ type: 'say', speaker: 0, presence: 'back' })
  a.send({ type: 'say', event: 'hello' })
  await until('and an event', () => b.said.length === 4)
  assert.deepEqual(b.said.at(-1), { type: 'said', identity: 'alice', event: 'hello' })
  assert.deepEqual(a.said, [])
  // workerd puts it to sleep 10 seconds after the last message.
  const born = await w.tell('born')
  await new Promise((r) => setTimeout(r, 12_000))
  assert.notEqual(await w.tell('born'), born)
  a.close()
  await until('gone with the socket', () => b.said.length === 5)
  assert.deepEqual(b.said.at(-1), {
    type: 'said',
    connection: (b.said[0] as { connection: number }).connection,
    identity: 'alice',
    speaker: 0,
    presence: null,
  })
})

test('a device of an earlier build that is taken connects, and one of another is told to update', async () => {
  const w = await world()
  await w.tell('join', { who: 'alice' })
  const old = await new Line(w, 'alice').open('old', digest(older('size')))
  assert.equal(old.heard[0].type, 'welcome')
  assert.deepEqual(await old.insert('t', { title: 'From the old one' }), ['applied'])
  assert.equal((await w.tell('tasks'))[0].size, 'small')
  assert.deepEqual((await new Line(w, 'alice').open('older', digest(older('title')))).heard, [{ type: 'incompatible' }])
})

test('the Worker tells one who is not signed in so, knows no other kind, and takes no page of another site', async () => {
  const w = await world()
  const nobody = await new Line(w, '').open()
  assert.deepEqual(nobody.heard, [{ type: 'refused', reason: 'unauthenticated' }])
  const get = async (path: string, headers = {}) => (await fetch(`http://${w.at}${path}`, { headers })).status
  assert.deepEqual(
    [await get('/sync/other/one?as=alice'), await get('/sync/toString/one?as=alice'), await get('/sync/app/one')],
    [404, 404, 401],
  )
  assert.equal(await get('/sync/app/one?as=alice', { origin: 'https://evil.example' }), 403)
  // Let through, it is told that a socket is what is wanted.
  assert.deepEqual(
    [
      await get('/sync/app/one?as=alice', { origin: 'https://friend.example' }),
      await get('/sync/app/one?as=alice', { origin: `http://${w.at}` }),
    ],
    [426, 426],
  )
})

test('an actor that was ended is so for good: who is connected is told, what it stored is gone, and it does not begin again', async () => {
  const w = await world()
  await w.tell('join', { who: 'alice' })
  const a = await new Line(w, 'alice').open()
  await a.insert('t', { title: 'One' })
  await w.tell('destroy')
  await until('she is told', () => a.closed)
  assert.deepEqual(a.heard.at(-1), { type: 'refused', reason: 'ended' })
  let stored: { tables: string[]; kv: string[] } = { tables: ['?'], kv: [] }
  for (let i = 0; i < 100 && stored.tables.length > 0; i++) {
    await new Promise((r) => setTimeout(r, 50))
    stored = await w.tell('stored')
  }
  assert.deepEqual(stored, { tables: [], kv: ['mofu-ended'] })
  await w.tell('stop')
  assert.deepEqual((await new Line(w, 'alice').open()).heard, [{ type: 'refused', reason: 'ended' }])
  assert.match((await w.tell('join', { who: 'alice' })).error, /ended/)
  assert.deepEqual(await w.tell('stored'), { tables: [], kv: ['mofu-ended'] })
})

// ---- downstream ----

const stream = async (w: Host, what: string, about: object = {}) =>
  (await fetch(`http://${w.at}/stream/${what}`, { method: 'POST', body: JSON.stringify(about) })).json() as Promise<any>
type Told = {
  call: number
  actor: string
  format: number
  pass: number
  version: number
  kind: string
  table?: string
  key?: unknown[]
  values?: Values
  visibility?: unknown
  follows?: unknown[]
}
/** What the stream has, once it has `n` records or more. */
const told = (w: Host, n: number): Promise<Told[]> => toldOnce(w, `${n} records`, (records) => records.length >= n)
/** One read at a time, each waited for: a read still on its way when the world stops is a failure of the test's. */
const toldOnce = async (w: Host, what: string, enough: (records: Told[]) => boolean): Promise<Told[]> => {
  let records: Told[] = []
  for (const end = Date.now() + 15_000; !enough((records = await stream(w, 'read'))); await new Promise((r) => setTimeout(r, 20))) {
    if (Date.now() > end) assert.fail(`the stream has not ${what}`)
  }
  return records
}
const brief = (records: Told[]) =>
  records.map((r) => (r.kind === 'all' ? `all ${r.pass}@${r.version}` : `${r.kind} ${r.table}/${r.key} ${r.pass}@${r.version}`))

test('what the rows have come to is told to the stream a little after they change: by the names SQLite has, without what is left out, once however often they changed', async () => {
  const w = await world()
  await w.tell('join', { who: 'alice' })
  await w.tell('insert', { title: 'not for bob, this', visibility: { hiddenFrom: ['bob'] } })
  await w.tell('log', { id: 'l' })
  const first = await told(w, 3)
  const [{ id }] = await w.tell('tasks')
  assert.deepEqual(
    first.map(({ call: _, ...r }) => r),
    [
      {
        actor: 'one',
        format: 1,
        pass: 1,
        version: 1,
        kind: 'row',
        table: 'members',
        key: ['alice'],
        values: { user_id: 'alice', role: 'member' },
        visibility: null,
        follows: [],
      },
      {
        actor: 'one',
        format: 1,
        pass: 1,
        version: 2,
        kind: 'row',
        table: 'tasks',
        key: [id],
        values: { id, title: 'not for bob, this', labels: '[]', done: 0, votes: 0, size: 'small', tags: '[]', fields: '{}' },
        visibility: { exclude: ['bob'] },
        follows: [],
      },
      { actor: 'one', format: 1, pass: 1, version: 0, kind: 'all' },
    ],
  )
  // Changes that come close together are one call, and a row is in it once.
  await w.tell('update', { id })
  await w.tell('tag', { id, tags: ['a'] })
  await w.tell('join', { who: 'bob' })
  const next = (await told(w, 5)).slice(3)
  assert.deepEqual(
    [brief(next), new Set(next.map((r) => r.call)).size, next[0]!.values!.tags],
    [[`row tasks/${id} 1@5`, 'row members/bob 1@6'], 1, '["a"]'],
  )
  await w.tell('remove', { id })
  assert.deepEqual(brief((await told(w, 6)).slice(5)), [`gone tasks/${id} 1@7`])
})

test('a stream that is not reached, or says it did not store, holds nothing up and makes nothing grow: nothing is taken as told, and the rows are told as they are once it stores', async () => {
  const w = await world()
  await w.tell('join', { who: 'alice' })
  const a = await new Line(w, 'alice').open()
  for (const how of ['unreachable', 'unavailable']) {
    await stream(w, 'fails', { how })
    if (how === 'unreachable') assert.deepEqual(await a.insert('t', { title: 'One' }), ['applied'])
    await new Promise((r) => setTimeout(r, 1500))
    assert.deepEqual(
      [await stream(w, 'read'), (await w.tell('stored')).tables.filter((t: string) => /queue|outbox/.test(t))],
      [[], []],
    )
  }
  // It asks again by itself, a little later each time.
  await stream(w, 'fails')
  assert.deepEqual(brief(await told(w, 3)), ['row members/alice 1@1', 'row tasks/t 1@2', 'all 1@0'])
})

test('a stream that stored and says it may not have is told again, which is no harm to who reads by versions; then the actor goes on from there', async () => {
  const w = await world()
  await w.tell('join', { who: 'alice' })
  await told(w, 2)
  await stream(w, 'fails', { how: 'unknown' })
  await w.tell('insert', { title: 'Two' })
  const twice = (await told(w, 4)).slice(2)
  assert.deepEqual(
    [brief(twice).map((r) => r.replace(/tasks\/.+ 1@/, 'tasks/… 1@')), new Set(twice.map((r) => r.call)).size],
    [['row tasks/… 1@2', 'row tasks/… 1@2'], 2],
  )
  await stream(w, 'fails')
  await w.tell('join', { who: 'bob' })
  const all = await toldOnce(w, 'bob', (records) => records.some((r) => r.table === 'members' && r.key![0] === 'bob'))
  const last = all.filter((r) => r.call === all.at(-1)!.call)
  // What was not known to be stored is in the call that is, with what came since: nothing is passed over.
  assert.deepEqual(
    brief(last)
      .map((r) => r.replace(/tasks\/.+ 1@/, 'tasks/… 1@'))
      .slice(-2),
    ['row tasks/… 1@2', 'row members/bob 1@3'],
  )
})

test('a row too large for a record is told as too large, and calls stay under what the stream takes: it refuses nothing', async () => {
  const w = await world()
  await w.tell('insert', { id: 'large', title: 'x'.repeat(950_000) })
  for (let i = 0; i < 5; i++) await w.tell('insert', { id: `t${i}`, title: 'y'.repeat(880_000) })
  const records = (await told(w, 7)).filter((r) => r.kind !== 'all')
  assert.deepEqual(
    [records.map((r) => r.kind), records.map((r) => r.version)],
    [
      ['large', 'row', 'row', 'row', 'row', 'row'],
      [1, 2, 3, 4, 5, 6],
    ],
  )
  assert.ok(new Set(records.map((r) => r.call)).size >= 2)
})

test('asked to, an actor tells of every row again; ended, it tells that nothing is left, and only then is what it stored gone', async () => {
  const w = await world()
  await w.tell('join', { who: 'alice' })
  await w.tell('join', { who: 'bob' })
  assert.deepEqual(brief(await told(w, 3)), ['row members/alice 1@1', 'row members/bob 1@2', 'all 1@0'])
  await w.tell('republish')
  assert.deepEqual(brief((await told(w, 6)).slice(3)), ['row members/alice 2@1', 'row members/bob 2@2', 'all 2@2'])
  // The stream refuses, and does not throw. Nothing is deleted until it has stored that nothing is left.
  await stream(w, 'fails', { how: 'disabled' })
  await w.tell('destroy')
  await new Promise((r) => setTimeout(r, 1500))
  assert.deepEqual([(await stream(w, 'read')).length, (await w.tell('stored')).tables.includes('members')], [6, true])
  await stream(w, 'fails')
  assert.deepEqual(brief((await told(w, 7)).slice(6)), ['all 3@2'])
  let stored: { tables: string[]; kv: string[] } = { tables: ['?'], kv: [] }
  for (let i = 0; i < 100 && stored.tables.length > 0; i++) {
    await new Promise((r) => setTimeout(r, 50))
    stored = await w.tell('stored')
  }
  assert.deepEqual(stored, { tables: [], kv: ['mofu-ended'] })
})
