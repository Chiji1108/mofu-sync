import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Host } from '../../durable-objects/test/host.ts'

// The example app's server, with its own tables and checks, and `derived` and `copy` where it worked things out by hand.

const all: Host[] = []
after(async () => {
  for (const w of all) {
    await w.stop()
    rmSync(w.folder, { recursive: true })
  }
})

test('the example workspace: each member\'s tasks in their own actor, unread counts and reaction counts as rows', async () => {
  const w = new Host(mkdtempSync(join(tmpdir(), 'mofu-')), { entry: new URL('./workspace/worker.ts', import.meta.url).pathname, actors: { WORKSPACES: 'WorkspaceActor', PEOPLE: 'PersonActor' }, flags: ['nodejs_compat'] })
  all.push(w)
  await w.start()
  const ask = async (path: string, about: object = {}) => {
    const answer = (await (await fetch(`http://${w.at}/${path}`, { method: 'POST', body: JSON.stringify(about) })).json()) as any
    if (answer?.error) throw new Error(answer.error)
    return answer
  }
  const comes = async (path: string, expected: unknown) => {
    let held: unknown
    for (const end = Date.now() + 5000; Date.now() < end; await new Promise((r) => setTimeout(r, 5))) {
      held = await ask(path)
      try {
        return assert.deepEqual(held, expected)
      } catch {}
    }
    assert.deepEqual(held, expected, path)
  }
  for (const name of ['a', 'b']) {
    await ask(`workspace/${name}/create`, { who: 'ann' })
    await ask(`workspace/${name}/invite`, { by: 'ann', who: 'bob' })
  }
  const mine = (workspace: string, taskId: string, title: string, done = false) => ({ workspace, taskId, title, done })

  // Tasks: what the example noted in a table of its own, sent at an alarm, and took whole in the person's actor.
  await ask('workspace/a/task', { id: '1', title: 'write', assignee: 'bob' })
  await ask('workspace/b/task', { id: '1', title: 'review', assignee: 'bob' })
  await ask('workspace/a/task', { id: '2', title: 'nobody\'s' })
  await comes('person/bob/tasks', [mine('a', '1', 'write'), mine('b', '1', 'review')])
  await ask('workspace/a/retask', { id: '1', values: { done: true } })
  await comes('person/bob/tasks', [mine('a', '1', 'write', true), mine('b', '1', 'review')])
  await ask('workspace/a/retask', { id: '1', values: { assignee: 'ann' } })
  await comes('person/bob/tasks', [mine('b', '1', 'review')])
  await comes('person/ann/tasks', [mine('a', '1', 'write', true)])
  await ask('workspace/b/remove', { by: 'ann', who: 'bob' })
  await comes('person/bob/tasks', [])

  // Unread counts: what the example counted when a device asked, and a device now has as rows.
  const unread = (userId: string, unread: number, channel = 'general') => ({ channel, userId, unread })
  assert.deepEqual(await ask('workspace/a/unreads'), [unread('ann', 0), unread('bob', 0)])
  await ask('workspace/a/say', { id: 'm1', who: 'ann', body: 'hello' })
  await ask('workspace/a/say', { id: 'm2', who: 'ann', body: 'not for bob', hiddenFrom: ['bob'] })
  assert.deepEqual(await ask('workspace/a/unreads'), [unread('ann', 0), unread('bob', 1)])
  await ask('workspace/a/read', { who: 'bob' })
  assert.deepEqual(await ask('workspace/a/unreads'), [unread('ann', 0), unread('bob', 0)])
  await ask('workspace/a/channel', { id: 'random' })
  assert.deepEqual(await ask('workspace/a/unreads'), [unread('ann', 0), unread('bob', 0), unread('ann', 0, 'random'), unread('bob', 0, 'random')])
  await ask('workspace/a/remove', { by: 'ann', who: 'bob' })
  assert.deepEqual(await ask('workspace/a/unreads'), [unread('ann', 0), unread('ann', 0, 'random')])

  await ask('workspace/a/react', { id: 'm1', who: 'ann', emoji: '+' })
  assert.deepEqual(await ask('workspace/a/counts'), [{ messageId: 'm1', emoji: '+', count: 1 }])
  await ask('workspace/a/unsay', { id: 'm1' })
  assert.deepEqual(await ask('workspace/a/counts'), [])
  assert.deepEqual(await ask('workspace/a/check'), [])
})
