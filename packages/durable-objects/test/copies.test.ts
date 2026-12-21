import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { copy } from '@mofu-sync/orm/table'
import { jobs as tasks, myTasks } from './generated.ts'
import { Copies } from '../src/copy.ts'
import { Host, heard as read, plain } from './host.ts'

// Copies between sync actors, in workerd: a workspace's rows as rows of each person's own actor.

const all: Host[] = []
const world = async () => {
  const w = new Host(mkdtempSync(join(tmpdir(), 'mofu-')), {
    entry: new URL('./copies.ts', import.meta.url).pathname,
    actors: { WORKSPACES: 'WorkspaceActor', PEOPLE: 'PersonActor' },
    flags: ['nodejs_compat'],
  })
  all.push(w)
  await w.start()
  const tell = async (path: string, about: object = {}) => {
    const answer = (await (await fetch(`http://${w.at}/${path}`, { method: 'POST', body: JSON.stringify(about) })).json()) as any
    if (answer?.error) throw new Error(answer.error)
    return answer
  }
  /** Asked until it is so: what is sent between actors is sent after the write, and not with it. */
  const comes = async (path: string, expected: unknown) => {
    let held: unknown
    for (const end = Date.now() + 5000; Date.now() < end; await new Promise((r) => setTimeout(r, 5))) {
      held = await tell(path)
      try {
        assert.deepEqual(held, expected)
        return
      } catch {}
    }
    assert.deepEqual(held, expected, path)
  }
  return { w, tell, comes }
}
after(async () => {
  for (const w of all) {
    await w.stop()
    rmSync(w.folder, { recursive: true })
  }
})
const task = (workspace: string, taskId: string, title: string, done = false) => ({ workspace, taskId, title, done })

test('a person has the tasks that are theirs, of every workspace, and loses one as it is given to another or deleted', async () => {
  const { tell, comes } = await world()
  for (const ws of ['a', 'b']) for (const who of ['ann', 'bob']) await tell(`workspace/${ws}/join`, { who })
  // The same id in two workspaces is two rows of the person's.
  await tell('workspace/a/task', { id: '1', title: 'write', to: 'ann' })
  await tell('workspace/b/task', { id: '1', title: 'read', to: 'ann' })
  await tell('workspace/a/task', { id: '2', title: "nobody's" })
  await comes('person/ann/tasks', [task('a', '1', 'write'), task('b', '1', 'read')])
  await comes('person/bob/tasks', [])
  await tell('workspace/a/retitle', { id: '1', title: 'rewrite' })
  await comes('person/ann/tasks', [task('a', '1', 'rewrite'), task('b', '1', 'read')])
  await tell('workspace/a/assign', { id: '1', to: 'bob' })
  await comes('person/ann/tasks', [task('b', '1', 'read')])
  await comes('person/bob/tasks', [task('a', '1', 'rewrite')])
  await tell('workspace/a/drop', { id: '1' })
  await comes('person/bob/tasks', [])
  await comes('workspace/a/owed', [])
})

test('a workspace that is ended takes what was copied of it with it, and is not kept by a person who ended before', async () => {
  const { tell, comes } = await world()
  for (const ws of ['a', 'b']) for (const who of ['ann', 'bob']) await tell(`workspace/${ws}/join`, { who })
  await tell('workspace/a/task', { id: '1', title: 'write', to: 'ann' })
  await tell('workspace/a/task', { id: '2', title: 'draw', to: 'bob' })
  await tell('workspace/b/task', { id: '1', title: 'read', to: 'ann' })
  await comes('person/ann/tasks', [task('a', '1', 'write'), task('b', '1', 'read')])
  await comes('person/bob/tasks', [task('a', '2', 'draw')])
  await tell('person/bob/end')
  await tell('workspace/a/end')
  await comes('person/ann/tasks', [task('b', '1', 'read')])
  // What it stored is deleted once everyone was told, bob as well: the table of what is owed is gone with the rest.
  for (const end = Date.now() + 5000; Date.now() < end; await new Promise((r) => setTimeout(r, 20)))
    if (
      await tell('workspace/a/owed').then(
        () => false,
        () => true,
      )
    )
      return
  assert.fail('the workspace still has what it stored')
})

test("a table whose rows follow another's is not copied", () => {
  const bound = copy('assigned', {
    from: tasks,
    into: myTasks,
    actor: 'assignee',
    source: 'workspace',
    columns: { task_id: 'id', title: 'title', done: 'done' },
  }).with({} as never)
  const of = {
    copies: [bound],
    synced: (t: unknown) => t === tasks,
    serverOnly: () => true,
    may: () => true,
    writer: () => ({}) as never,
    keys: () => [],
  }
  new Copies({} as never, { ...of, follows: () => false })
  assert.throws(
    () => new Copies({} as never, { ...of, follows: () => true }),
    /"jobs" follows the rows of another table, and such a table is not copied/,
  )
})

test('who leaves a workspace loses what was theirs there, and has it again on coming back; a row they may not be sent is not theirs', async () => {
  const { tell, comes } = await world()
  for (const ws of ['a', 'b']) await tell(`workspace/${ws}/join`, { who: 'ann' })
  await tell('workspace/a/task', { id: '1', title: 'write', to: 'ann' })
  await tell('workspace/b/task', { id: '1', title: 'read', to: 'ann' })
  // Hers by its column, and hidden from her by its visibility: a device of hers is not sent it, and her actor is not.
  await tell('workspace/a/task', { id: 'hidden', title: 'a surprise', to: 'ann', visibility: { hiddenFrom: ['ann'] } })
  // Someone who was never let in is sent nothing, whatever names them.
  await tell('workspace/a/task', { id: '3', title: 'for a stranger', to: 'eve' })
  await comes('person/ann/tasks', [task('a', '1', 'write'), task('b', '1', 'read')])
  await comes('person/eve/tasks', [])
  await tell('workspace/a/leave', { who: 'ann' })
  await comes('person/ann/tasks', [task('b', '1', 'read')])
  await tell('workspace/a/retitle', { id: '1', title: 'written while away' })
  await comes('workspace/a/owed', [])
  await comes('person/ann/tasks', [task('b', '1', 'read')])
  await tell('workspace/a/join', { who: 'ann' })
  await comes('person/ann/tasks', [task('a', '1', 'written while away'), task('b', '1', 'read')])
  await tell('workspace/a/join', { who: 'eve' })
  await comes('person/eve/tasks', [task('a', '3', 'for a stranger')])
})

test("a person's list of channels, out of every workspace: the last message of each and how many are unread", async () => {
  const { tell, comes } = await world()
  for (const ws of ['a', 'b']) for (const who of ['ann', 'bob']) await tell(`workspace/${ws}/join`, { who })
  await tell('workspace/a/say', { channel: 'general', who: 'bob', body: 'hello' })
  await tell('workspace/a/say', { channel: 'general', who: 'bob', body: 'anyone?' })
  await tell('workspace/b/say', { channel: 'general', who: 'ann', body: 'here' })
  const talk = (workspace: string, last: string, unread: number) => ({ workspace, channel: 'general', last, unread })
  await comes('person/ann/talks', [talk('a', 'anyone?', 2), talk('b', 'here', 0)])
  await comes('person/bob/talks', [talk('a', 'anyone?', 0), talk('b', 'here', 1)])
  await tell('workspace/a/read', { channel: 'general', who: 'ann' })
  await comes('person/ann/talks', [talk('a', 'anyone?', 0), talk('b', 'here', 0)])
  await tell('workspace/a/leave', { who: 'ann' })
  await comes('person/ann/talks', [talk('b', 'here', 0)])
})

test('whose access the app says to look at again is sent what is theirs again, with no other change', async () => {
  const { tell, comes } = await world()
  await tell('workspace/a/join', { who: 'ann' })
  await tell('workspace/a/task', { id: '1', title: 'write', to: 'ann' })
  await comes('person/ann/tasks', [task('a', '1', 'write')])
  await comes('workspace/a/owed', [])
  const before = await tell('workspace/a/sent')
  await tell('workspace/a/recheck', { who: 'ann' })
  // Only the assigned task. This actor has never sent the user any
  // channel summaries, so there is no summary to retract.
  await comes('workspace/a/sent', before + 1)
  await comes('workspace/a/owed', [])
})

test("a device of the person's is sent the copies, and may not write them", async () => {
  const { w, tell, comes } = await world()
  await tell('workspace/a/join', { who: 'ann' })
  await tell('workspace/a/task', { id: '1', title: 'write', to: 'ann' })
  await comes('person/ann/tasks', [task('a', '1', 'write')])
  const heard: any[] = []
  const ws = new WebSocket(`ws://${w.at}/sync/person/ann?as=ann`)
  ws.binaryType = 'arraybuffer'
  ws.addEventListener('message', (e) => heard.push(read(e)))
  await new Promise((open, no) => (ws.addEventListener('open', open), ws.addEventListener('error', no)))
  ws.send(
    plain.fromDevice({
      type: 'hello',
      contract: await tell('person/ann/digest'),
      client: 'd',
      account: 'ann',
      actor: null,
      cursor: null,
      syncedIdentity: null,
    }),
  )
  const until = async (is: () => boolean) => {
    for (const end = Date.now() + 5000; !is(); await new Promise((r) => setTimeout(r, 5)))
      assert.ok(Date.now() < end, JSON.stringify(heard))
  }
  const changes = () => heard.flatMap((m) => (m.type === 'changes' ? m.changes : []))
  await until(() => changes().length === 1)
  assert.deepEqual(changes()[0].values, { workspace: 'a', task_id: '1', title: 'write', done: 0 })
  await tell('workspace/a/retitle', { id: '1', title: 'rewrite' })
  await until(() => changes().length === 2)
  assert.deepEqual([changes()[1].kind, changes()[1].values], ['update', { title: 'rewrite' }])
  ws.send(
    plain.fromDevice({
      type: 'push',
      batch: 1,
      ops: [
        {
          seq: 1,
          table: 'my_tasks',
          key: ['a', '1'],
          gen: changes()[0].gen,
          kind: 'update',
          values: { title: { value: 'mine', base: 0 } },
        },
      ],
    }),
  )
  await until(() => heard.some((m) => m.results?.length))
  assert.deepEqual(heard.find((m) => m.results?.length).results, [[1, 'rejected', 'only the server writes this']])
  ws.close()
})

test('many changes in a short time are few messages, and what could not be sent is owed until it is', async () => {
  const { tell, comes } = await world()
  await tell('workspace/a/join', { who: 'ann' })
  await tell('workspace/a/task', { id: '1', title: 'write', to: 'ann' })
  await comes('person/ann/tasks', [task('a', '1', 'write')])
  const before = await tell('workspace/a/sent')
  // In one transaction each, one after another, without waiting.
  await Promise.all(Array.from({ length: 200 }, (_, i) => tell('workspace/a/retitle', { id: '1', title: `title ${i}` })))
  await tell('workspace/a/retitle', { id: '1', title: 'the last' })
  await comes('person/ann/tasks', [task('a', '1', 'the last')])
  await comes('workspace/a/owed', [])
  const sent = (await tell('workspace/a/sent')) - before
  console.log(`201 changes: ${sent} messages`)
  assert.ok(sent < 201 && sent >= 1, `${sent}`)
  // The person's actor writes only what differs: a row sent again as it is makes no version.
  const version = await tell('person/ann/version')
  await tell('workspace/a/task', { id: '2', title: "another's", to: 'bob' })
  await comes('workspace/a/owed', [])
  assert.equal(await tell('person/ann/version'), version)

  await tell('person/ann/fail', { times: 1 })
  await tell('workspace/a/retitle', { id: '1', title: 'not yet' })
  await comes('workspace/a/owed', [{ copy: 'assigned', actor: 'ann' }])
  assert.deepEqual(await tell('person/ann/tasks'), [task('a', '1', 'the last')])
  // Other changes are independent. The failed recipient retries on the alarm.
  await tell('workspace/a/task', { id: '9', title: 'unrelated' })
  await comes('person/ann/tasks', [task('a', '1', 'not yet')])
  await comes('workspace/a/owed', [])
})

test('replayed snapshots and late updates cannot undo an edit or a retraction, even after an eviction', async () => {
  const { w, tell, comes } = await world()
  const row = { task_id: 'one', title: 'latest', done: 0 }
  const send = (version: number, rows: unknown[]) => tell('person/ann/replay', { from: 'a', version, rows })
  await send(2, [row])
  const version = await tell('person/ann/version')
  await send(2, [{ ...row, title: 'duplicate' }])
  await send(1, [])
  assert.equal(await tell('person/ann/version'), version)
  await comes('person/ann/tasks', [task('a', 'one', 'latest')])
  await assert.rejects(
    send(3, [
      { ...row, title: 'partial' },
      { ...row, extra: 1 },
    ]),
    /Invalid columns/,
  )
  await comes('person/ann/tasks', [task('a', 'one', 'latest')])
  await send(3, [])
  await w.stop()
  await w.start()
  await send(3, [row])
  await send(1, [row])
  await comes('person/ann/tasks', [])
  await send(4, [row])
  await comes('person/ann/tasks', [task('a', 'one', 'latest')])
})

test('an unacknowledged delivery can be retracted immediately when a member leaves', async () => {
  const { tell, comes } = await world()
  await tell('workspace/a/join', { who: 'alice' })
  await tell('person/alice/lose')
  await tell('workspace/a/task', { id: 'one', to: 'alice', title: 'private' })
  await comes('person/alice/tasks', [task('a', 'one', 'private')])
  await comes('workspace/a/owed', [{ copy: 'assigned', actor: 'alice' }])
  await tell('workspace/a/leave', { who: 'alice' })
  await comes('person/alice/tasks', [])
  await comes('workspace/a/owed', [])
})

test('a failed recipient cannot starve a later page of a large group', async () => {
  const { tell, comes } = await world()
  await tell('person/user000/fail', { times: 3 })
  await tell('workspace/a/seed', { count: 130 })
  await comes('person/user129/tasks', [task('a', 'user129', 'user129')])
  assert.deepEqual(await tell('person/user000/tasks'), [])
  await tell('person/user000/fail', { times: 0 })
  await tell('workspace/a/retitle', { id: 'user000', title: 'latest' })
  await comes('person/user000/tasks', [task('a', 'user000', 'latest')])
  await comes('workspace/a/owed', [])
})
