import assert from 'node:assert/strict'
import { test } from 'node:test'
import { act, scenes, view } from '../src/scenes.ts'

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

test('what a reader does by hand: every order of a few actions leaves nothing wrong', () => {
  const moves = [
    act.offline('Alice'), act.online('Alice'), act.offline('Bob'), act.online('Bob'),
    act.add('Alice'), act.rename('Alice', 2), act.assign('Bob', 'Bob'), act.assign('Alice', 'Alice'),
    act.vote('Bob'), act.remove('Bob'), act.add('Bob', 3),
  ]
  let seed = 7
  const pick = () => moves[(seed = (seed * 48271) % 2147483647) % moves.length]!
  for (let history = 0; history < 300; history++) {
    const steps = [...act.online('Alice'), ...act.online('Bob'), ...act.deliver]
    for (let i = 0; i < 12; i++) steps.push(...pick(), ...act.deliver)
    assert.deepEqual(view(steps).problems, [])
    const end = view([...steps, ...act.online('Alice'), ...act.online('Bob'), ...act.deliver, ...act.deliver])
    for (const device of end.devices) assert.deepEqual(device.sees, end.server.rows)
  }
})
