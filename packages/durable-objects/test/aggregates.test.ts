import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Host } from './host.ts'

// A trial of rows worked out from other rows, in workerd: written with what an app's server is given, and synced as any rows.

const all: Host[] = []
const world = async () => {
  const w = new Host(mkdtempSync(join(tmpdir(), 'mofu-')), { entry: new URL('./aggregates.ts', import.meta.url).pathname, actors: { WORKSPACES: 'WorkspaceActor' }, flags: ['nodejs_compat'] })
  all.push(w)
  await w.start()
  const tell = async (what: string, about: object = {}) => {
    const answer = (await (await fetch(`http://${w.at}/workspace/a/${what}`, { method: 'POST', body: JSON.stringify(about) })).json()) as any
    if (answer?.error) throw new Error(answer.error)
    return answer
  }
  for (const who of ['ann', 'bob']) await tell('join', { who })
  return { w, tell }
}
after(async () => {
  for (const w of all) {
    await w.stop()
    rmSync(w.folder, { recursive: true })
  }
})

test('how many of each reaction a message has: counted as they come and go, and gone with the message', async () => {
  const { tell } = await world()
  await tell('say', { id: 'm', channel: 'general', who: 'ann', body: 'hello' })
  await tell('react', { id: 'm', who: 'ann', emoji: '+' })
  await tell('react', { id: 'm', who: 'bob', emoji: '+' })
  await tell('react', { id: 'm', who: 'bob', emoji: '!' })
  assert.deepEqual(await tell('counts'), [{ messageId: 'm', emoji: '!', count: 1 }, { messageId: 'm', emoji: '+', count: 2 }])
  await tell('unreact', { id: 'm', who: 'bob', emoji: '!' })
  assert.deepEqual(await tell('counts'), [{ messageId: 'm', emoji: '+', count: 1 + 1 }])
  await tell('unsay', { id: 'm' })
  assert.deepEqual(await tell('counts'), [])
})

test('each member\'s list of channels: the last message they may see and how many they have not read, through edits, deletes and leaving', async () => {
  const { tell } = await world()
  const talk = (userId: string, last: string | null, unread: number, channel = 'general') => ({ channel, userId, last, unread })
  await tell('say', { id: '1', channel: 'general', who: 'bob', body: 'hello' })
  await tell('say', { id: '2', channel: 'general', who: 'bob', body: 'anyone?' })
  assert.deepEqual(await tell('talks'), [talk('ann', 'anyone?', 2), talk('bob', 'anyone?', 0)])
  await tell('edit', { id: '2', body: 'anyone there?' })
  assert.deepEqual(await tell('talks'), [talk('ann', 'anyone there?', 2), talk('bob', 'anyone there?', 0)])
  // One that is hidden from her is not her last, and is not counted for her.
  await tell('say', { id: '3', channel: 'general', who: 'bob', body: 'not for ann', hiddenFrom: ['ann'] })
  assert.deepEqual(await tell('talks'), [talk('ann', 'anyone there?', 2), talk('bob', 'not for ann', 0)])
  await tell('read', { channel: 'general', who: 'ann' })
  assert.deepEqual((await tell('talks'))[0], talk('ann', 'anyone there?', 0))
  await tell('say', { id: '4', channel: 'general', who: 'bob', body: 'again' })
  await tell('unsay', { id: '4' })
  await tell('unsay', { id: '2' })
  assert.deepEqual(await tell('talks'), [talk('ann', 'hello', 0), talk('bob', 'not for ann', 0)])
  await tell('leave', { who: 'ann' })
  assert.deepEqual(await tell('talks'), [talk('bob', 'not for ann', 0)])
  await tell('join', { who: 'ann' })
  assert.deepEqual((await tell('talks'))[0], talk('ann', 'hello', 0))
})

test('how much of each list of tasks is done, as tasks are finished, moved and deleted', async () => {
  const { tell } = await world()
  for (const id of ['1', '2', '3']) await tell('task', { id, list: 'now' })
  await tell('finish', { id: '1' })
  assert.deepEqual(await tell('progress'), [{ list: 'now', done: 1, total: 3 }])
  // From one list to another: both are worked out again.
  await tell('move', { id: '1', list: 'later' })
  assert.deepEqual(await tell('progress'), [{ list: 'later', done: 1, total: 1 }, { list: 'now', done: 0, total: 2 }])
  await tell('drop', { id: '1' })
  assert.deepEqual(await tell('progress'), [{ list: 'now', done: 0, total: 2 }])
})

test('a device is sent what is worked out as rows, and only its own of what is one person\'s; all of it can be worked out again', async () => {
  const { w, tell } = await world()
  await tell('say', { id: 'm', channel: 'general', who: 'bob', body: 'hello' })
  await tell('react', { id: 'm', who: 'bob', emoji: '+' })
  await tell('task', { id: '1', list: 'now' })
  const heard: any[] = []
  const ws = new WebSocket(`ws://${w.at}/sync/workspace/a?as=ann`)
  ws.addEventListener('message', (e) => heard.push(JSON.parse(e.data as string)))
  await new Promise((open, no) => (ws.addEventListener('open', open), ws.addEventListener('error', no)))
  ws.send(JSON.stringify({ type: 'hello', contract: await tell('digest'), client: 'd', account: 'ann', actor: null, cursor: null, syncedIdentity: null }))
  const changes = () => heard.flatMap((m) => (m.type === 'changes' ? m.changes : []))
  const until = async (is: () => boolean) => {
    for (const end = Date.now() + 5000; !is(); await new Promise((r) => setTimeout(r, 5))) assert.ok(Date.now() < end, JSON.stringify(heard))
  }
  const of = (table: string) => changes().filter((c) => c.table === table).map((c) => c.values)
  await until(() => of('progress').length === 1)
  assert.deepEqual(of('talks'), [{ channel: 'general', user_id: 'ann', last: 'hello', unread: 1 }])
  // The counts of a message are sent with it, where its channel is asked for.
  ws.send(JSON.stringify({ type: 'ask', request: 1, table: 'messages', partition: 'general' }))
  await until(() => heard.some((m) => m.type === 'page'))
  assert.deepEqual(heard.find((m) => m.type === 'page').rows.map((r: any) => [r.table, r.values]), [['messages', { id: 'm', channel: 'general', author: 'bob', body: 'hello' }], ['reactions', { message_id: 'm', user_id: 'bob', emoji: '+' }], ['reaction_counts', { message_id: 'm', emoji: '+', count: 1 }]])
  assert.deepEqual(of('progress'), [{ list: 'now', done: 0, total: 1 }])
  ws.close()

  const before = [await tell('counts'), await tell('talks'), await tell('progress')]
  await tell('spoil')
  assert.notDeepEqual([await tell('counts'), await tell('talks'), await tell('progress')], before)
  await tell('rebuild')
  assert.deepEqual([await tell('counts'), await tell('talks'), await tell('progress')], before)
})

test('what it costs: rows read and written for one more reaction, one more message, and a task finished', async () => {
  const { tell } = await world()
  const out: Record<string, unknown>[] = []
  const cost = async (what: string, body: () => Promise<unknown>) => {
    await tell('cost')
    const began = performance.now()
    await body()
    out.push({ what, ms: Math.round(performance.now() - began), ...(await tell('cost')) })
  }
  await tell('say', { id: 'm', channel: 'general', who: 'ann', body: 'hello' })
  await cost('a reaction, the 1st of its kind', () => tell('react', { id: 'm', who: 'ann', emoji: '+' }))
  for (let from = 0; from < 6000; from += 2000) await tell('react many', { id: 'm', from, rows: 2000, emoji: '+' })
  await cost('a reaction, the 6,002nd of its kind', () => tell('react', { id: 'm', who: 'bob', emoji: '+' }))
  for (let i = 0; i < 48; i++) await tell('join', { who: `m${i}` })
  for (let from = 0; from < 10; from++) await tell('say many', { id: `x${from}-`, channel: 'general', who: 'bob', rows: 1000 })
  await cost('a message, to 50 members who each have 10,000 unread', () => tell('say', { id: 'one more', channel: 'general', who: 'bob', body: 'one more' }))
  await cost('one member reads the channel to its end', () => tell('read', { channel: 'general', who: 'ann' }))
  await tell('read all', { channel: 'general' })
  await cost('a message, to 50 members who have read it all', () => tell('say', { id: 'and another', channel: 'general', who: 'bob', body: 'and another' }))
  for (let i = 0; i < 500; i++) await tell('task', { id: `t${i}`, list: 'now' })
  await cost('a task finished, in a list of 500', () => tell('finish', { id: 't1' }))
  console.table(out)
})
