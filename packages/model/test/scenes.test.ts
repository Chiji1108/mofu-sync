import assert from 'node:assert/strict'
import { test } from 'node:test'
import { act, scenes, signals, view } from '../src/scenes.ts'

// The site draws these. Each must be a history the model finds nothing wrong
// with, and must end with every device holding what the actor holds.
for (const scene of scenes) {
  test(`scene ${scene.id}: nothing is wrong at any frame, and it ends settled`, () => {
    for (const frame of scene.frames) assert.deepEqual(view(frame.steps).problems, [], frame.label)
    const end = view(scene.frames.at(-1)!.steps)
    for (const device of end.devices) {
      assert.deepEqual(device.log, [], device.name)
      assert.deepEqual(device.confirmed, end.server.rows, device.name)
      assert.deepEqual(device.sees, end.server.rows, device.name)
    }
  })
}

test('scene channels: a device is sent only the channels it holds', () => {
  const frames = scenes.find((s) => s.id === 'channels')!.frames.map((f) => view(f.steps))
  const bob = (i: number) => frames[i]!.devices[1]!.messages.map((m) => m.key)
  assert.deepEqual(bob(1), ['m1'])
  assert.deepEqual(bob(2), ['m1'])
  assert.deepEqual(bob(3), ['m1', 'm2'])
  assert.deepEqual(bob(4), ['m2'])
  assert.deepEqual(frames[4]!.server.messages.map((m) => m.key), ['m1', 'm2'])
})

test('scene pages: a channel arrives newest first, a page at a time', () => {
  const frames = scenes.find((s) => s.id === 'pages')!.frames.map((f) => view(f.steps))
  const bob = (i: number) => frames[i]!.devices[1]!
  assert.deepEqual(bob(1).messages.map((m) => m.key), ['m4', 'm5'])
  assert.deepEqual(bob(2).messages.map((m) => m.key), ['m2', 'm3', 'm4', 'm5'])
  assert.equal(bob(2).holding[0]!.fromTheFirst, false)
  assert.deepEqual(bob(3).messages.map((m) => m.key), ['m1', 'm2', 'm3', 'm4', 'm5'])
  assert.equal(bob(3).holding[0]!.fromTheFirst, true)
  assert.deepEqual(bob(4).messages.map((m) => m.key), ['m1', 'm2', 'm3', 'm4', 'm5', 'm6'])
  assert.deepEqual(frames[4]!.devices[0]!.messages.map((m) => m.key), ['m4', 'm5', 'm6'])
})

test('scene reactions: a reaction goes where its message is held', () => {
  const frames = scenes.find((s) => s.id === 'reactions')!.frames.map((f) => view(f.steps))
  const bob = (i: number) => frames[i]!.devices[1]!.messages.map((m) => [m.key, m.reactions])
  assert.deepEqual(bob(1), [['m2', 0], ['m3', 1]])
  assert.deepEqual(bob(2), [['m2', 0], ['m3', 1]])
  assert.deepEqual(bob(3), [['m1', 1], ['m2', 0], ['m3', 1]])
})

test('scene blocked: a message kept from someone reaches none of their devices', () => {
  const frames = scenes.find((s) => s.id === 'blocked')!.frames.map((f) => view(f.steps))
  for (const i of [1, 2, 3]) assert.equal(frames[i]!.devices[1]!.messages.some((m) => m.key === 'm1'), false)
  assert.deepEqual(frames[3]!.devices[0]!.messages.map((m) => m.key), ['m1', 'm2'])
  assert.deepEqual(frames[3]!.server.messages[0]!.keptFrom, ['Bob'])
})

test('scene put-back: what came after the copy is gone, and what was never applied is sent', () => {
  const frames = scenes.find((s) => s.id === 'put-back')!.frames.map((f) => view(f.steps))
  assert.equal(frames[2]!.server.rows[0]!.title, 'Draft the brief')
  // Put back: the epoch is another, and the title is the copy's.
  assert.deepEqual([frames[3]!.server.epoch, frames[3]!.server.rows[0]!.title], [1, 'Write the brief'])
  assert.deepEqual(frames[3]!.devices.map((d) => d.online), [false, false])
  // Bob takes it whole; Alice's vote, never applied, is sent to the actor as it now is.
  assert.equal(frames[4]!.devices[1]!.sees[0]!.title, 'Write the brief')
  assert.deepEqual(frames[5]!.server.rows, [{ title: 'Write the brief', assignee: 'no one', votes: 1, notes: [] }])
})

test('scene notes: two lines written apart are both in the notes, and no one is told anything', () => {
  const frames = scenes.find((s) => s.id === 'notes')!.frames.map((f) => view(f.steps))
  assert.deepEqual(frames[1]!.devices.map((d) => d.sees[0]!.notes), [['Ask legal', 'Two pages at most'], ['Ask legal', 'Due Friday']])
  assert.deepEqual(frames[1]!.server.rows[0]!.notes, ['Ask legal'])
  // Alice has Bob's line confirmed, and her own on top of it.
  assert.deepEqual(frames[3]!.devices[0]!.confirmed[0]!.notes, ['Ask legal', 'Due Friday'])
  assert.deepEqual(frames[3]!.devices[0]!.sees[0]!.notes, ['Ask legal', 'Two pages at most', 'Due Friday'])
  const all = ['Ask legal', 'Two pages at most', 'Due Friday']
  assert.deepEqual([frames[4]!.server.rows[0]!.notes, ...frames[4]!.devices.map((d) => d.sees[0]!.notes)], [all, all, all])
  assert.deepEqual(frames[4]!.devices.flatMap((d) => d.told), [])
})

test('scene handed-on: an entry handed on twice is applied once', () => {
  const frames = scenes.find((s) => s.id === 'handed-on')!.frames.map((f) => view(f.steps))
  assert.deepEqual(frames[1]!.downstream, { waiting: [], reader: { reached: 0, rows: [] } })
  assert.equal(frames[2]!.downstream.waiting.length, 2)
  assert.deepEqual(frames[3]!.downstream.reader, { reached: 1, rows: frames[3]!.server.rows })
  assert.equal(frames[5]!.downstream.waiting.length, 2)
  assert.deepEqual(frames[6]!.downstream, { waiting: [], reader: { reached: 2, rows: frames[6]!.server.rows } })
})

test('what a reader does by hand: every order of a few actions leaves nothing wrong', () => {
  const moves = [
    act.offline('Alice'), act.online('Alice'), act.offline('Bob'), act.online('Bob'),
    act.add('Alice'), act.rename('Alice', 2), act.assign('Bob', 'Bob'), act.assign('Alice', 'Alice'),
    act.vote('Bob'), act.remove('Bob'), act.add('Bob', 3), act.note('Alice', 1), act.note('Bob', 2), act.note('Bob', 1),
    act.open('Alice', 'design'), act.open('Bob', 'design'), act.leave('Bob', 'design'), act.older('Bob', 'design'),
    act.say('Alice', 'design', 1), act.say('Bob', 'random', 2), act.say('Alice', 'design', 3, ['Bob']), act.react('Bob', 'm1'), act.react('Alice', 'm3'),
    act.copy(), act.putBack(), act.handOn(), act.handOn(false), act.read(),
  ]
  let seed = 7
  const pick = () => moves[(seed = (seed * 48271) % 2147483647) % moves.length]!
  for (let history = 0; history < 1000; history++) {
    const steps = [...act.online('Alice'), ...act.online('Bob'), ...act.deliver]
    for (let i = 0; i < 12; i++) steps.push(...pick(), ...act.deliver)
    assert.deepEqual(view(steps).problems, [])
    const end = view([...steps, ...act.online('Alice'), ...act.online('Bob'), ...act.deliver, ...act.deliver])
    for (const device of end.devices) assert.deepEqual(device.sees, end.server.rows)
  }
})

// What a figure draws moving between a device and the server.
const said = (id: string) => {
  const { frames } = scenes.find((s) => s.id === id)!
  return frames.map((f, i) => signals(f.steps, i === 0 ? 0 : frames[i - 1]!.steps.length).map((s) => `${s.from} > ${s.to}: ${s.kind}`))
}

test('signals of offline-edit: nothing moves while Alice is offline, and her change goes up when she is back', () => {
  const [, offline, bob, back, confirmed] = said('offline-edit')
  assert.deepEqual(offline, [])
  assert.deepEqual(bob, ['Bob > server: push', 'server > Bob: confirmed'])
  assert.deepEqual(back, ['Alice > server: hello', 'server > Alice: welcome', 'server > Alice: changes'])
  assert.deepEqual(confirmed, ['Alice > server: push', 'server > Alice: confirmed', 'server > Bob: changes'])
})

test('signals of pages: rows asked for come back as rows', () => {
  const moved = said('pages').flat()
  assert.ok(moved.includes('Bob > server: ask') || moved.includes('Alice > server: ask'), moved.join(', '))
  assert.ok(moved.some((m) => m.endsWith(': rows')), moved.join(', '))
  assert.ok(!moved.some((m) => m.endsWith(': said')))
})

test('signals: a change that did not hold comes back as refused, and each message is counted once', () => {
  const { frames } = scenes.find((s) => s.id === 'offline-edit')!
  const base = frames[0]!.steps
  // Both assign the task to themselves while apart; Bob's reaches the server first.
  const apart = [...base, ...act.offline('Alice'), ...act.assign('Alice', 'Alice'), ...act.assign('Bob', 'Bob'), ...act.deliver]
  const back = [...apart, ...act.online('Alice'), ...act.deliver]
  const moved = signals(back, apart.length).map((s) => `${s.from} > ${s.to}: ${s.kind}`)
  assert.ok(moved.includes('server > Alice: refused'), moved.join(', '))
  assert.ok(!moved.includes('server > Alice: confirmed'))
  // Taken a step at a time, the same messages, each once.
  const parts = Array.from({ length: back.length - apart.length }, (_, i) => signals(back.slice(0, apart.length + i + 1), apart.length + i)).flat()
  assert.deepEqual(parts, signals(back, apart.length))
})
