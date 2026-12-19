import { test } from 'node:test'
import { HoldingDevice } from './held.ts'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Core, Rejected, type Ask, type Changes, type Connection, type Next, type Page, type Push, type Values, type Welcome } from '@mofu-sync/server'
import { nodeSql } from '../../server/test/node.ts'
import { Device, type Session } from '../src/device.ts'
import { definitionOf, nodeDatabase } from './node.ts'
import { ClientWorld } from './beside.ts'

// Rows that follow a row, between the client and the server's core: a message, the reactions to it, and what is said of a reaction.

const text = (name: string) => ({ name, type: 'text' as const, nullable: false, representation: 'value' as const })
const tables = [
  { name: 'notes', key: ['id'], columns: [text('id'), text('messageId'), text('emoji')], paged: false, parent: { table: 'reactions', by: ['messageId', 'emoji'] } },
  { name: 'reactions', key: ['messageId', 'emoji'], columns: [text('messageId'), text('emoji'), text('by')], paged: false, parent: { table: 'messages', by: ['messageId'] } },
  { name: 'messages', key: ['id'], columns: [text('id'), text('channel'), text('body')], partitionBy: 'channel', paged: true },
]
const create = (more = '') => `create table messages (id text not null primary key, channel text not null, body text not null${more});
  create table reactions (messageId text not null, emoji text not null, "by" text not null${more}, primary key (messageId, emoji));
  create table notes (id text not null primary key, messageId text not null, emoji text not null${more})`

class Phone {
  db = new DatabaseSync(':memory:')
  device!: HoldingDevice
  session!: Session
  line?: Connection
  up: (Push | Ask | Next)[] = []
  down: (Welcome | Changes | Page)[] = []
  id: string
  core: Core
  constructor(id: string, core: Core) {
    this.id = id
    this.core = core
    this.db.exec(create(', workspace text'))
  }
  async start() {
    this.device = new HoldingDevice(nodeDatabase(() => this.db), { identity: this.id, definitions: [definitionOf(tables, 'c')] })
    await this.device.start(this.id)
    await this.device.want({ actor: 'workspace/w', table: 'messages', partition: 'x' })
    return this
  }
  async connect() {
    const { session, hello } = await this.device.open('workspace/w')
    Object.assign(this, { session, up: [], down: [] })
    const line: Connection = { client: this.id, identity: this.id, place: null, send: (m) => void this.down.push(JSON.parse(JSON.stringify(m))), close: () => (this.line = undefined) }
    this.line = line
    this.core.hello(line, hello)
    await this.settle()
  }
  leave() {
    this.core.closed(this.line!)
    this.line = undefined
  }
  async say() {
    this.up.push(...(await this.device.asks(this.session)))
    const push = await this.device.push(this.session)
    if (push) this.up.push(push)
  }
  serve() {
    for (const m of this.up.splice(0)) m.type === 'ask' ? this.core.ask(this.line!, m) : m.type === 'push' ? this.core.push(this.line!, m) : this.core.next(this.line!)
  }
  async read() {
    const m = this.down.shift()!
    if (m.type === 'welcome') await this.device.welcome(this.session, m)
    else if (m.type === 'page') await this.device.page(this.session, m)
    else if (!(await this.device.receive(this.session, m))) this.up.push({ type: 'next' })
  }
  async settle() {
    do {
      while (this.down.length > 0) await this.read()
      await this.say()
      this.serve()
    } while (this.up.length + this.down.length > 0)
  }
  /** What the app sees: the messages, the reactions and the notes. */
  get sees() {
    const all = (q: string) => this.db.prepare(q).all().map((r) => r.x).join(' ')
    return [all('select id as x from messages order by id'), all('select messageId || emoji as x from reactions order by x'), all('select id as x from notes order by id')]
  }
  async outcomes() {
    return (await this.device.outcomes()).map((o) => `${o.change} ${o.table} ${Object.values(o.key).join('')}: ${o.outcome.kind}`)
  }
  get outbox() {
    return this.db.prepare(`select "table" || ' ' || (op ->> '$.kind') as x from mofu_outbox order by seq`).all().map((r) => r.x)
  }
}

type Said = { exclude?: string[]; include?: string[] } | Rejected | undefined
/** An actor with messages a and b, one reaction to a and a note on that, and some phones that hold the channel. */
const world = async (ids: string[], check: (w: { table: string; identity: string; before: Values | null; after: Values | null }) => Said = () => undefined, partBytes?: number) => {
  const actor = new DatabaseSync(':memory:')
  actor.exec(create())
  const told: string[] = []
  const core = new Core({
    sql: nodeSql(actor), manifest: { actor: 'workspace/w', tables }, now: () => 0, newActorId: () => 'a1', check, partBytes, pageSize: { messages: 2 },
    extension: (e) => void told.push(...e.changes.map((c) => `${c.kind} ${c.table}`)),
  })
  core.start()
  let gen = 0
  const message = (id: string, visibility = {}) => core.insert('messages', { id, channel: 'x', body: id }, `g${gen++}`, visibility)
  const react = (messageId: string, emoji: string, visibility = {}) => core.insert('reactions', { messageId, emoji, by: 'server' }, `g${gen++}`, visibility)
  const note = (id: string, messageId: string, emoji: string) => core.insert('notes', { id, messageId, emoji }, `g${gen++}`)
  message('a'), message('b'), react('a', '+'), note('n', 'a', '+')
  const phones: Phone[] = []
  for (const id of ids) phones.push(await new Phone(id, core).start())
  for (const p of phones) await p.connect()
  const count = (table: string) => actor.prepare(`select count(*) as n from ${table}`).get()!.n
  return { core, actor, phones, message, react, note, told, count, all: async () => { for (let i = 0; i < 3; i++) for (const p of phones) if (p.line) await p.settle() } }
}

test('a message comes with its reactions, and a delete of it takes them, here, there and on the server: one operation, and one thing remembered', async () => {
  const { phones: [x, y], all, told, count } = await world(['x', 'y'])
  assert.deepEqual([x!.sees, y!.sees], [['a b', 'a+', 'n'], ['a b', 'a+', 'n']])
  told.length = 0
  x!.db.exec(`delete from messages where id = 'a'`)
  assert.deepEqual([x!.sees, x!.outbox], [['b', '', ''], ['messages delete']])
  await all()
  assert.deepEqual([x!.sees, y!.sees, await x!.outcomes()], [['b', '', ''], ['b', '', ''], []])
  assert.deepEqual([count('messages'), count('reactions'), count('notes'), count('mofu_tombstones')], [1, 0, 0, 1])
  assert.deepEqual(told, ['delete messages'])
  for (const p of [x!, y!]) assert.equal(p.db.prepare('select count(*) as n from mofu_rows').get()!.n, 1)
})

test('a delete the server refuses gives the message back with its reactions, and those that came meanwhile', async () => {
  const { phones: [x], react } = await world(['x'], ({ after }) => (after ? undefined : new Rejected('it is kept')))
  x!.leave()
  x!.db.exec(`insert into reactions values ('a', '!', 'x', 'w'); delete from messages where id = 'a'`)
  assert.deepEqual(x!.sees, ['b', '', ''])
  react('a', '?')
  await x!.connect()
  assert.deepEqual(x!.sees, ['a b', 'a! a+ a?', 'n'])
  assert.deepEqual(await x!.outcomes(), ['delete messages a: rejected'])
})

test('letting a channel go is no delete: its messages and reactions leave this device alone, what was written is still sent, and all come back', async () => {
  const { core, phones: [x, y], all, count, react } = await world(['x', 'y'])
  x!.leave()
  x!.db.exec(`insert into reactions values ('b', '!', 'x', 'w'); update reactions set "by" = 'x' where emoji = '+'`)
  const channel = { actor: 'workspace/w', table: 'messages', partition: 'x' }
  await x!.device.unwant(channel)
  assert.deepEqual([x!.sees, x!.outbox], [['', '', ''], ['reactions insert', 'reactions update']])
  await x!.connect()
  await all()
  assert.deepEqual([x!.sees, y!.sees, count('mofu_tombstones')], [['', '', ''], ['a b', 'a+ b!', 'n'], 0])
  assert.equal(y!.db.prepare(`select "by" from reactions where emoji = '+'`).get()!.by, 'x')
  // What comes to a message it does not hold is passed over.
  react('a', '?')
  await all()
  assert.deepEqual([x!.sees[1], x!.db.prepare('select count(*) as n from mofu_rows').get()!.n], ['', 0])
  await x!.device.want(channel)
  await all()
  assert.deepEqual(x!.sees, ['a b', 'a+ a? b!', 'n'])
  assert.throws(() => core.ask(x!.line!, { type: 'ask', request: 9, table: 'reactions', keys: [['a', '+']] }), /sent with the rows it follows/)
  assert.throws(() => x!.device.fetch('workspace/w', 'reactions', [['a', '+']]), /comes with the rows it follows/)
})

test('a message made again under its key has none of the reactions to the one before, wherever a device was meanwhile', async () => {
  const { core, phones: [x, y, z], all, message, react, count } = await world(['x', 'y', 'z'])
  // One reacted to the first while it was away; another has deleted and made it again itself.
  y!.leave()
  y!.db.exec(`insert into reactions values ('a', '!', 'y', 'w')`)
  core.delete('messages', ['a'])
  message('a')
  react('a', '2')
  await all()
  assert.deepEqual(x!.sees, ['a b', 'a2', ''])
  await y!.connect()
  assert.deepEqual([y!.sees, await y!.outcomes()], [['a b', 'a2', ''], ['insert reactions a!: gone']])
  z!.leave()
  z!.db.exec(`delete from messages where id = 'a'; insert into messages values ('a', 'x', 'again', 'w'); insert into reactions values ('a', '3', 'z', 'w')`)
  assert.deepEqual(z!.sees, ['a b', 'a3', ''])
  await z!.connect()
  await all()
  for (const p of [x!, y!, z!]) assert.deepEqual(p.sees, ['a b', 'a3', ''])
  assert.deepEqual([await z!.outcomes(), count('reactions')], [[], 1])
})

test('a reaction made while away is applied where the message still is, and is gone where it was deleted or refused', async () => {
  const { core, phones: [x, y], all } = await world(['x', 'y'], ({ table, after }) => (table === 'messages' && after?.body === 'bad' ? new Rejected('not that') : undefined))
  x!.leave()
  x!.db.exec(`insert into reactions values ('a', '!', 'x', 'w'); insert into notes values ('m', 'a', '!', 'w'); insert into reactions values ('b', '!', 'x', 'w');
    insert into messages values ('c', 'x', 'bad', 'w'); insert into reactions values ('c', '!', 'x', 'w'); insert into messages values ('d', 'x', 'd', 'w'); insert into reactions values ('d', '!', 'x', 'w')`)
  assert.deepEqual(x!.sees, ['a b c d', 'a! a+ b! c! d!', 'm n'])
  core.delete('messages', ['a'])
  await x!.connect()
  await all()
  for (const p of [x!, y!]) assert.deepEqual(p.sees, ['b d', 'b! d!', ''])
  assert.deepEqual(await x!.outcomes(), ['insert reactions a!: gone', 'insert notes m: gone', 'insert messages c: rejected', 'insert reactions c!: gone'])
  // To a message that is not here there is nothing to react to.
  assert.throws(() => x!.db.exec(`insert into reactions values ('a', '?', 'x', 'w')`), /the row this one follows is not here/)
})

test('a reaction is for those who are sent its message, and of them for whom its own check says', async () => {
  const { actor, phones: [x, y, z], all, message, react, note } = await world(['x', 'y', 'z'], ({ table, identity, before, after }) => (table === 'reactions' && identity === 'x' && !before && after ? { exclude: ['z'] } : undefined))
  message('s', { exclude: ['y'] })
  react('s', '+'), note('t', 's', '+')
  await all()
  x!.db.exec(`insert into reactions values ('s', '!', 'x', 'w')`)
  await all()
  const seen = () => [x!, y!, z!].map((p) => p.sees.slice(0, 2).map((s) => s.split(' ').filter((r) => r.startsWith('s')).join(' ')))
  const right = [['s', 's! s+'], ['', ''], ['s', 's+']]
  assert.deepEqual(seen(), right)
  assert.deepEqual(JSON.parse(actor.prepare(`select _mofu_visibility as v from reactions where emoji = '!'`).get()!.v as string), { exclude: ['y', 'z'] })
  // Live, by the page and whole, it is the same.
  for (const p of [x!, y!, z!]) {
    p.leave()
    await p.device.giveUpCursor('workspace/w')
    await p.connect()
  }
  assert.deepEqual(seen(), right)
  assert.deepEqual([y!.sees, z!.sees], [['b', '', ''], ['b s', 's+', 't']])
  // One who is not sent the message finds no message to react to.
  const line: Connection = { client: 'q', identity: 'y', place: null, send: (m) => void sent.push(JSON.parse(JSON.stringify(m))), close() {} }
  const sent: (Welcome | Changes)[] = []
  const gen = JSON.parse(actor.prepare(`select _mofu_metadata as m from messages where id = 's'`).get()!.m as string).g[0]
  y!.core.hello(line, { type: 'hello', contract: 'c', client: 'q', account: 'y', actor: null, cursor: null, syncedIdentity: null })
  y!.core.push(line, { type: 'push', batch: 1, ops: [{ seq: 1, table: 'reactions', key: ['s', '?'], gen: 'z', kind: 'insert', parent: gen, seen: 99, values: { messageId: 's', emoji: '?', by: 'y' } }] })
  assert.deepEqual((sent.at(-1) as Changes).results, [[1, 'gone']])
})

for (const partBytes of [undefined, 1]) test(`reactions that change while the page of their message is on its way${partBytes ? ', and the changes come in parts' : ''}`, async () => {
  const { core, phones: [x], message, react } = await world(['x'], undefined, partBytes)
  const p = x!
  message('c'), message('d')
  await p.settle()
  const channel = { actor: 'workspace/w', table: 'messages', partition: 'x' }
  /** It begins the channel again, and asks for the page that has the first message, with its reaction and the note. */
  const ask = async () => {
    await p.device.unwant(channel)
    await p.device.want(channel)
    await p.settle()
    // A page is two messages, and as little as one where a message may be no larger.
    for (let held = 2; partBytes && held < 4; held++) await p.device.readOn(channel), await p.settle()
    assert.ok(!p.sees[0]!.includes('a'))
    await p.device.readOn(channel)
    await p.say()
  }
  for (const when of ['before it is read', 'after it is read']) {
    await ask()
    if (when === 'after it is read') p.serve()
    core.transaction(() => {
      core.update('reactions', ['a', '+'], { by: when })
      react('a', when[0]!)
      react('b', when[0]!)
      core.delete('reactions', ['b', when[0]!])
    })
    p.serve()
    await p.settle()
    assert.equal(p.db.prepare(`select "by" from reactions where messageId = 'a' and emoji = '+'`).get()!.by, when)
    assert.deepEqual(p.sees, ['a b c d', when === 'before it is read' ? 'a+ ab' : 'a+ aa ab', 'n'])
  }
  // Deleted after the page was read, the message is gone with all of it.
  await ask()
  p.serve()
  core.delete('messages', ['a'])
  await p.settle()
  assert.deepEqual(p.sees, ['b c d', '', ''])
})

test('a write made on what was sent before, and confirmed as the device began again, is known to be made on that', async () => {
  const w = new ClientWorld(1)
  const at = { d: 0, table: 'm' as const, key: 'k' }
  const go = async (...what: string[]) => { for (const s of what) await w.step({ do: s, d: 0 } as never) }
  await go('connect', 'actorReads', 'deviceReads')
  await w.step({ do: 'insert', ...at, bad: false, a: 0, b: null, n: 0, doc: [], partition: 'x', parentKey: '', exclude: [] })
  await go('deviceReads', 'push')
  await w.step({ do: 'want', d: 0, partition: 'x' })
  await w.step({ do: 'set', ...at, bad: false, col: 'b', value: 1 })
  await go('connect', 'actorReads', 'deviceReads', 'deviceReads', 'push', 'actorReads', 'deviceReads', 'connect', 'actorReads', 'deviceReads', 'deviceReads')
})
