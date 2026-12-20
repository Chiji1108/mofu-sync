import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { AnotherIdentityError } from '../src/index.ts'
import { until } from '../../durable-objects/test/host.ts'
import { App, host, lines, stopAll } from './app.ts'

// Who may connect, what a device is told of it, and what becomes of what it holds and has not sent: the client with real
// sockets to a Durable Object in workerd.

after(stopAll)
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const two = async () => {
  const h = await host()
  const [a, b] = [await new App(h, 'alice').open(), await new App(h, 'bob').open()]
  for (const x of [a, b]) await x.one.connect(), await x.synced()
  return { h, a, b }
}
const ids = (x: App) => x.rows.map((r) => r.id)

test('removed and rechecked in one transaction, a person is told so, and is not sent what that transaction wrote', async () => {
  const { h, a, b } = await two()
  await h.tell('access', { who: 'bob', then: 'recheck' })
  await until('bob is told', () => b.now === 'noAccess')
  await until('alice has it', () => ids(a).includes('after bob nothing'))
  assert.deepEqual(ids(b), [])
  // What he writes is kept here, and nothing is tried until the app asks.
  b.make('mine')
  const { sockets } = b
  await wait(1500)
  assert.deepEqual([b.sockets, b.now, b.pending], [sockets, 'noAccess', ['one']])
  await b.one.connect()
  await until('it was asked again', () => b.sockets === sockets + 1 && b.now === 'noAccess')
  // Let in again, with nothing said of a membership, he goes on where he was.
  await h.tell('access', { who: 'bob', may: 'write' })
  await b.one.connect()
  await b.synced()
  assert.deepEqual([ids(b).includes('mine'), b.failed], [true, []])
})

test('where the transaction fails nobody is closed, and where the actor stops just after it the person is refused as they connect again', async () => {
  const { h, b } = await two()
  const { sockets } = b
  await h.tell('access', { who: 'bob', then: 'fails' })
  await h.tell('insert', { rows: 1 })
  await until('bob is sent what comes after', () => ids(b).includes('r0'))
  assert.deepEqual([b.now, b.sockets], ['synced', sockets])
  await h.tell('access', { who: 'bob', then: 'stops' })
  await until('bob is told', () => b.now === 'noAccess')
  assert.deepEqual(ids(b), ['r0'])
})

test('with no recheck a person goes on being sent what is written, but nothing of theirs is taken, nor a page given', async () => {
  const { h, a, b } = await two()
  await h.tell('lines', { room: 'a', rows: 3 })
  await h.tell('access', { who: 'bob' })
  await until('bob is sent it all the same', () => ids(b).includes('after bob nothing'))
  assert.equal(b.now, 'synced')
  b.make('mine')
  await until('bob is told', () => b.now === 'noAccess')
  assert.deepEqual([(await h.tell('state')).rows.length, b.pending, b.failed], [1, ['one'], []])
  // Alice is asked for a page where bob was asked for a write.
  await h.tell('access', { who: 'alice' })
  await assert.rejects(a.one.partition(lines, 'a').loadNewest(), { reason: 'noAccess' })
  await until('alice is told', () => a.now === 'noAccess')
  assert.deepEqual(a.lines(), [])
})

test('asleep while what they may do changes, the actor looks at whoever stayed connected as it wakes', async () => {
  const { h, a, b } = await two()
  const { sockets } = b
  await h.tell('access', { who: 'bob' })
  await until('bob is still there', () => ids(b).length === 1)
  const born = await h.tell('born')
  await wait(15_000)
  a.make('t')
  await until('bob is told', () => b.now === 'noAccess')
  assert.ok((await h.tell('born')) > born, 'the actor had been put to sleep')
  assert.deepEqual([ids(b), b.sockets], [['after bob nothing'], sockets])
  await a.synced()
})

test('one who may only read is sent what is written, and what they write is refused', async () => {
  const { h, b } = await two()
  await h.tell('access', { who: 'bob', may: 'read', then: 'recheck' })
  await until('bob is sent it', () => ids(b).length === 1)
  b.make('mine')
  await until('it is refused', () => b.failed.length === 1)
  assert.deepEqual([b.failed[0]!.failure, ids(b)], [{ kind: 'rejected', reason: 'only reading is allowed here' }, ['after bob read']])
})

test('removed and let in again while away, what a person had not sent is handed back; with only their role changed, it is sent', async () => {
  const h = await host()
  await h.tell('access', { who: 'bob', may: 'write', membership: 'first' })
  const b = await new App(h, 'bob').open()
  await b.one.connect(), await b.synced()
  await b.one.disconnect()
  b.make('a')
  // The role changes, and not the membership.
  await h.tell('access', { who: 'bob', may: 'read', membership: 'first' })
  await h.tell('access', { who: 'bob', may: 'write', membership: 'first' })
  await b.one.connect(), await b.synced()
  assert.deepEqual([ids(b).includes('a'), b.failed], [true, []])

  await b.one.disconnect()
  b.make('b')
  await h.tell('access', { who: 'bob' })
  await h.tell('access', { who: 'bob', may: 'write', membership: 'second' })
  await b.one.connect(), await b.synced()
  assert.deepEqual(b.failed.map((o) => [o.key, o.failure, (o.values as { title: string }).title]), [[{ id: 'b' }, { kind: 'notSent' }, 'b']])
  assert.deepEqual([ids(b), b.pending], [(await h.tell('state')).rows.map((r: { id: string }) => r.id), []])
  // And what is written from here on is sent.
  b.make('c')
  await b.one.waitForPendingWrites()
  assert.ok((await h.tell('state')).rows.some((r: { id: string }) => r.id === 'c'))
})

test('let in anew while connected, a device connects again under it and hands back nothing it was answered', async () => {
  const { h, b } = await two()
  b.make('a'), await b.one.waitForPendingWrites()
  await h.tell('access', { who: 'bob', may: 'write', membership: 'second', then: 'recheck' })
  await until('it is connected again', () => b.sockets === 2 && b.now === 'synced')
  assert.deepEqual([ids(b), b.failed], [['a', 'after bob write second'], []])
})

test('a database opens for the account it was first opened for and no other, and nothing of it is told', async () => {
  const h = await host()
  const a = await new App(h, 'alice').open(undefined, true)
  await h.tell('access', { who: 'alice', may: 'read' })
  a.make('mine')
  await a.one.connect()
  await until('it is refused', () => a.kept === 1)
  a.as = a.identity = 'bob'
  // Nothing is done to it for another: the app's migrations are not run on it.
  let migrated = false
  await assert.rejects(a.open(undefined, false, { migrate: async () => void (migrated = true) }), AnotherIdentityError)
  assert.deepEqual([a.kept, a.failed, migrated], [1, [], false])
  a.as = a.identity = 'alice'
  await a.open()
  await until('alice is told', () => a.failed.length === 1)
})

test('signed in at the server as another, or as nobody, a device is told so, and neither side sends a row', async () => {
  const h = await host()
  await h.tell('insert', { rows: 1 })
  const a = await new App(h, 'alice').open()
  a.make('mine')
  for (const [i, who] of ['bob', ''].entries()) {
    a.as = who
    await a.one.connect()
    await until('it is told', () => a.messages === i + 1)
    assert.equal(a.now, 'unauthenticated')
    assert.deepEqual([ids(a), a.pending, (await h.tell('state')).rows.length], [['mine'], ['one'], 1])
  }
  a.as = 'alice'
  await a.one.connect(), await a.synced()
  assert.deepEqual(ids(a), ['mine', 'r0'])
})

test('a client given a token says it with the socket, asks for it before each connection, and with none connects to nothing', async () => {
  const h = await host()
  await h.tell('insert', { rows: 1 })
  const a = new App(h, 'alice')
  // A token is any text: it is the app's sign-in that reads it. Another's is another identity than the database's, and the server says so.
  let token: string | null = 'bob/ü+='
  let asked = 0
  a.token = async () => (asked++, token)
  await a.open()
  a.make('mine')
  await a.one.connect()
  await until('it is told', () => a.now === 'unauthenticated')
  assert.deepEqual([asked, a.sockets, ids(a)], [1, 1, ['mine']])
  // Signed out: no socket is opened.
  token = null
  await a.one.connect()
  await until('it is asked for', () => asked === 2)
  assert.deepEqual([a.now, a.sockets], ['unauthenticated', 1])
  token = 'alice'
  await a.one.connect(), await a.synced()
  assert.deepEqual([ids(a), asked, a.sockets], [['mine', 'r0'], 3, 2])
  // A socket that named protocols is told which was taken: a browser closes one that is not.
  assert.equal(a.ws!.protocol, 'mofu')
})

test('an app used before anyone signs in keeps its rows to itself, and gives them to whoever does', async () => {
  const h = await host()
  const a = new App(h, 'alice')
  // Mofu is not started, and the rows name no sync actor.
  a.db.exec(`insert into tasks (id, title) values ('t1', 'One'), ('t2', 'Two')`)
  a.db.exec(`update tasks set title = 'Two, changed' where id = 't2'`)
  await a.open()
  a.db.exec(`insert into tasks (id, title) values ('t3', 'Three')`)
  await a.one.connect(), await a.synced()
  assert.deepEqual([(await h.tell('state')).rows, a.pending], [[], []])
  a.write(`update tasks set workspace = 'one'`)
  await a.one.waitForPendingWrites()
  assert.deepEqual((await h.tell('state')).rows.map((r: { title: string }) => r.title), ['One', 'Two, changed', 'Three'])
})
