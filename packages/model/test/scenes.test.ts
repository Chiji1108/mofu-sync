import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seen, type DeviceSnapshot, type Snapshot, type Table } from '../../inspection/src/index.ts'
import { act, events, inspect, scenes } from '../src/scenes.ts'

// What is tested here is what an observer is given: tables of rows, and events.
const rows = (tables: Table[], name: string) => tables.find((t) => t.name === name)!.rows
const tasks = (tables: Table[]) => rows(tables, 'tasks').map((r) => r.values)
const messages = (tables: Table[]) => rows(tables, 'messages').map((r) => r.key)
const reactions = (tables: Table[]) => messages(tables).map((key) => [key, rows(tables, 'reactions').filter((r) => r.values.message === key).length])
const server = (s: Snapshot) => s.actors[0]!
const local = (d: DeviceSnapshot) => {
  if (!seen(d.local)) throw new Error(`${d.id} was not observed`)
  return d.local
}
const frames = (id: string) => scenes.find((s) => s.id === id)!.frames.map((f) => inspect(f.steps))

// The site draws these. Each must be a history the model finds nothing wrong
// with, and must end with every device holding what the actor holds.
for (const scene of scenes) {
  test(`scene ${scene.id}: nothing is wrong at any frame, and it ends settled`, () => {
    for (const frame of scene.frames) assert.deepEqual(inspect(frame.steps).diagnostics, [], frame.label)
    const end = inspect(scene.frames.at(-1)!.steps)
    for (const device of end.devices) {
      assert.deepEqual(local(device).outbox, [], device.id)
      assert.deepEqual(tasks(local(device).confirmed), tasks(server(end).tables), device.id)
      assert.deepEqual(tasks(local(device).tables), tasks(server(end).tables), device.id)
    }
  })
}

test('scene channels: a device is sent only the channels it holds', () => {
  const at = frames('channels')
  const bob = (i: number) => messages(local(at[i]!.devices[1]!).tables)
  assert.deepEqual(bob(1), ['m1'])
  assert.deepEqual(bob(2), ['m1'])
  assert.deepEqual(bob(3), ['m1', 'm2'])
  assert.deepEqual(bob(4), ['m2'])
  assert.deepEqual(messages(server(at[4]!).tables), ['m1', 'm2'])
})

test('scene pages: a channel arrives newest first, a page at a time', () => {
  const at = frames('pages')
  const bob = (i: number) => local(at[i]!.devices[1]!)
  assert.deepEqual(messages(bob(1).tables), ['m4', 'm5'])
  assert.deepEqual(messages(bob(2).tables), ['m2', 'm3', 'm4', 'm5'])
  assert.equal(bob(2).holding[0]!.fromTheFirst, false)
  assert.deepEqual(messages(bob(3).tables), ['m1', 'm2', 'm3', 'm4', 'm5'])
  assert.equal(bob(3).holding[0]!.fromTheFirst, true)
  assert.deepEqual(messages(bob(4).tables), ['m1', 'm2', 'm3', 'm4', 'm5', 'm6'])
  assert.deepEqual(messages(local(at[4]!.devices[0]!).tables), ['m4', 'm5', 'm6'])
})

test('scene reactions: a reaction goes where its message is held', () => {
  const at = frames('reactions')
  const bob = (i: number) => reactions(local(at[i]!.devices[1]!).tables)
  assert.deepEqual(bob(1), [['m2', 0], ['m3', 1]])
  assert.deepEqual(bob(2), [['m2', 0], ['m3', 1]])
  assert.deepEqual(bob(3), [['m1', 1], ['m2', 0], ['m3', 1]])
})

test('scene blocked: a message that excludes someone reaches none of their devices', () => {
  const at = frames('blocked')
  for (const i of [1, 2, 3]) assert.equal(messages(local(at[i]!.devices[1]!).tables).includes('m1'), false)
  assert.deepEqual(messages(local(at[3]!.devices[0]!).tables), ['m1', 'm2'])
  assert.deepEqual(rows(server(at[3]!).tables, 'messages')[0]!.values.excluded, ['Bob'])
})

test('scene restored: what came after the copy is gone, and what was never sent is handed back', () => {
  const at = frames('restored')
  assert.equal(tasks(server(at[2]!).tables)[0]!.title, 'Draft the brief')
  // Restored: the epoch is another, and the title is the copy's.
  assert.deepEqual([server(at[3]!).epoch, tasks(server(at[3]!).tables)[0]!.title], [1, 'Write the brief'])
  assert.deepEqual(at[3]!.devices.map((d) => d.connection), ['closed', 'closed'])
  // Bob takes it whole; Alice's vote, made on the actor as it was, leaves her outbox and she is told.
  assert.equal(tasks(local(at[4]!.devices[1]!).tables)[0]!.title, 'Write the brief')
  assert.deepEqual(tasks(server(at[5]!).tables), [{ title: 'Write the brief', assignee: 'no one', votes: 0, notes: [] }])
  assert.deepEqual(local(at[5]!.devices[0]!).notices.map((n) => n.outcome), ['reset'])
  assert.deepEqual(local(at[5]!.devices[0]!).outbox, [])
})

test('scene notes: two lines written apart are both in the notes, and no one is told anything', () => {
  const at = frames('notes')
  const notes = (tables: Table[]) => tasks(tables)[0]!.notes
  assert.deepEqual(at[1]!.devices.map((d) => notes(local(d).tables)), [['Ask legal', 'Two pages at most'], ['Ask legal', 'Due Friday']])
  assert.deepEqual(notes(server(at[1]!).tables), ['Ask legal'])
  // Alice has Bob's line confirmed, and her own on top of it.
  assert.deepEqual(notes(local(at[3]!.devices[0]!).confirmed), ['Ask legal', 'Due Friday'])
  assert.deepEqual(notes(local(at[3]!.devices[0]!).tables), ['Ask legal', 'Two pages at most', 'Due Friday'])
  const all = ['Ask legal', 'Two pages at most', 'Due Friday']
  assert.deepEqual([notes(server(at[4]!).tables), ...at[4]!.devices.map((d) => notes(local(d).tables))], [all, all, all])
  assert.deepEqual(at[4]!.devices.flatMap((d) => local(d).notices), [])
})

test('scene delivered-downstream: an entry delivered downstream twice is applied once', () => {
  const at = frames('delivered-downstream')
  const waiting = (i: number) => server(at[i]!).delivered as string[]
  const reader = (i: number) => ({ reached: at[i]!.readers[0]!.reached, rows: tasks(at[i]!.readers[0]!.tables) })
  assert.deepEqual([waiting(1), reader(1)], [[], { reached: 0, rows: [] }])
  assert.equal(waiting(2).length, 2)
  assert.deepEqual(reader(3), { reached: 1, rows: tasks(server(at[3]!).tables) })
  assert.equal(waiting(5).length, 2)
  assert.deepEqual([waiting(6), reader(6)], [[], { reached: 2, rows: tasks(server(at[6]!).tables) }])
})

test('what a reader does by hand: every order of a few actions leaves nothing wrong', () => {
  const moves = [
    act.offline('Alice'), act.online('Alice'), act.offline('Bob'), act.online('Bob'),
    act.add('Alice'), act.rename('Alice', 2), act.assign('Bob', 'Bob'), act.assign('Alice', 'Alice'),
    act.vote('Bob'), act.remove('Bob'), act.add('Bob', 3), act.note('Alice', 1), act.note('Bob', 2), act.note('Bob', 1),
    act.open('Alice', 'design'), act.open('Bob', 'design'), act.leave('Bob', 'design'), act.older('Bob', 'design'),
    act.say('Alice', 'design', 1), act.say('Bob', 'random', 2), act.say('Alice', 'design', 3, ['Bob']), act.react('Bob', 'm1'), act.react('Alice', 'm3'),
    act.copy(), act.restore(), act.deliverDownstream(), act.deliverDownstream(false), act.read(),
  ]
  let seed = 7
  const pick = () => moves[(seed = (seed * 48271) % 2147483647) % moves.length]!
  for (let history = 0; history < 1000; history++) {
    const steps = [...act.online('Alice'), ...act.online('Bob'), ...act.deliver]
    for (let i = 0; i < 12; i++) steps.push(...pick(), ...act.deliver)
    assert.deepEqual(inspect(steps).diagnostics, [])
    const end = inspect([...steps, ...act.online('Alice'), ...act.online('Bob'), ...act.deliver, ...act.deliver])
    for (const device of end.devices) assert.deepEqual(tasks(local(device).tables), tasks(server(end).tables))
  }
})

// What a figure draws moving between a device and the server: the events that are messages.
const sent = (steps: Parameters<typeof events>[0], since: number) =>
  events(steps, since).flatMap((e) => (e.kind === 'message' ? [`${e.from} > ${e.to}: ${e.what}`] : []))
const said = (id: string) => {
  const { frames } = scenes.find((s) => s.id === id)!
  return frames.map((f, i) => sent(f.steps, i === 0 ? 0 : frames[i - 1]!.steps.length))
}

test('messages of offline-edit: nothing moves while Alice is offline, and her change goes up when she is back', () => {
  const [, offline, bob, back, confirmed] = said('offline-edit')
  assert.deepEqual(offline, [])
  assert.deepEqual(bob, ['Bob > server: push', 'server > Bob: confirmed'])
  assert.deepEqual(back, ['Alice > server: hello', 'server > Alice: welcome', 'server > Alice: changes'])
  assert.deepEqual(confirmed, ['Alice > server: push', 'server > Alice: confirmed', 'server > Bob: changes'])
})

test('messages of pages: rows asked for come back as rows', () => {
  const moved = said('pages').flat()
  assert.ok(moved.includes('Bob > server: ask') || moved.includes('Alice > server: ask'), moved.join(', '))
  assert.ok(moved.some((m) => m.endsWith(': rows')), moved.join(', '))
  assert.ok(!moved.some((m) => m.endsWith(': said')))
})

test('messages: a change that was not applied comes back as refused, and each message is counted once', () => {
  const { frames } = scenes.find((s) => s.id === 'offline-edit')!
  const base = frames[0]!.steps
  // Both assign the task to themselves while apart; Bob's reaches the server first.
  const apart = [...base, ...act.offline('Alice'), ...act.assign('Alice', 'Alice'), ...act.assign('Bob', 'Bob'), ...act.deliver]
  const back = [...apart, ...act.online('Alice'), ...act.deliver]
  const moved = sent(back, apart.length)
  assert.ok(moved.includes('server > Alice: refused'), moved.join(', '))
  assert.ok(!moved.includes('server > Alice: confirmed'))
  // Taken a step at a time, the same messages, each once.
  const parts = Array.from({ length: back.length - apart.length }, (_, i) => events(back.slice(0, apart.length + i + 1), apart.length + i)).flat()
  assert.deepEqual(parts, events(back, apart.length))
})

test('events: what is done where no message is, in the order it was done', () => {
  const { frames } = scenes.find((s) => s.id === 'offline-edit')!
  const told = (i: number) => events(frames[i]!.steps, frames[i - 1]!.steps.length).map((e) => (e.kind === 'message' ? e.what : e.kind))
  // Alice goes offline and renames the task: nothing is sent.
  assert.deepEqual(told(1), ['disconnected', 'wrote'])
  // Bob's change is written, sent, applied and then confirmed to him.
  assert.deepEqual(told(2), ['wrote', 'push', 'applied', 'confirmed'])
  assert.deepEqual(told(3), ['connected', 'hello', 'welcome', 'changes'])
})

test('events: an app is told of a change that was not applied, after the message that says so', () => {
  const { frames } = scenes.find((s) => s.id === 'edit-together')!
  const last = events(frames.at(-1)!.steps, frames.at(-2)!.steps.length)
  const refused = last.findIndex((e) => e.kind === 'message' && e.what === 'refused')
  assert.ok(refused >= 0)
  assert.deepEqual(last[refused + 1], { kind: 'told', device: 'Bob', outcome: 'rejected', text: 'not saved: someone else assigned it first' })
})
