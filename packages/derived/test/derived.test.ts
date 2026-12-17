import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Host } from '../../durable-objects/test/host.ts'

// A trial of rows worked out from other rows, in workerd: written with what an app's server is given, and synced as any rows.

const all: Host[] = []
const world = async () => {
  const w = new Host(mkdtempSync(join(tmpdir(), 'mofu-')), { entry: new URL('./app.ts', import.meta.url).pathname, actors: { WORKSPACES: 'WorkspaceActor', PEOPLE: 'PersonActor' }, flags: ['nodejs_compat'] })
  all.push(w)
  await w.start()
  const ask = async (path: string, about: object = {}) => {
    const answer = (await (await fetch(`http://${w.at}/${path}`, { method: 'POST', body: JSON.stringify(about) })).json()) as any
    if (answer?.error) throw new Error(answer.error)
    return answer
  }
  const tell = (what: string, about: object = {}) => ask(`workspace/a/${what}`, about)
  /** Asked until it is so: what is sent between actors is sent after the write. */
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
  for (const who of ['ann', 'bob']) await tell('join', { who })
  return { w, ask, tell, comes }
}
after(async () => {
  for (const w of all) {
    await w.stop()
    rmSync(w.folder, { recursive: true })
  }
})
const talk = (userId: string, last: string, unread: number, channel = 'general') => ({ channel, userId, last, unread })

test('aggregate: how many of each reaction a message has, and how much of a list is done, through every kind of change', async () => {
  const { tell } = await world()
  await tell('say', { id: 'm', channel: 'general', who: 'ann', body: 'hello' })
  await tell('react', { id: 'm', who: 'ann', emoji: '+' })
  await tell('react', { id: 'm', who: 'bob', emoji: '+' })
  await tell('react', { id: 'm', who: 'bob', emoji: '!' })
  assert.deepEqual(await tell('counts'), [{ messageId: 'm', emoji: '!', count: 1 }, { messageId: 'm', emoji: '+', count: 2 }])
  await tell('unreact', { id: 'm', who: 'bob', emoji: '!' })
  assert.deepEqual(await tell('counts'), [{ messageId: 'm', emoji: '+', count: 2 }])
  // Its reactions are deleted with a message without a word, and so do their counts: they are that message's too.
  await tell('unsay', { id: 'm' })
  assert.deepEqual(await tell('counts'), [])

  for (const id of ['1', '2', '3']) await tell('task', { id, list: 'now' })
  await tell('finish', { id: '1' })
  assert.deepEqual(await tell('progress'), [{ list: 'now', done: 1, total: 3 }])
  // From one list to another: both are worked out again.
  await tell('move', { id: '1', list: 'later' })
  assert.deepEqual(await tell('progress'), [{ list: 'later', done: 1, total: 1 }, { list: 'now', done: 0, total: 2 }])
  await tell('drop', { id: '1' })
  assert.deepEqual(await tell('progress'), [{ list: 'now', done: 0, total: 2 }])
  assert.deepEqual(await tell('check'), [])
})

test('what is worked out for everyone counts only rows everyone is sent: nobody learns of one that is hidden from them', async () => {
  const { tell } = await world()
  await tell('say', { id: '1', channel: 'general', who: 'bob', body: 'hello' })
  await tell('say', { id: '2', channel: 'general', who: 'bob', body: 'not for ann', hiddenFrom: ['ann'] })
  assert.deepEqual(await tell('sizes'), [{ channel: 'general', messages: 1 }])
  // What is one person's says what that person may be sent.
  assert.deepEqual(await tell('talks'), [talk('ann', 'hello', 1), talk('bob', 'not for ann', 0)])
})

test('aggregate, the first row of a group: the last message of a channel, with its text, its writer and its time out of one row', async () => {
  const { tell } = await world()
  const last = async () => (await tell('latest')).map(({ at, ...row }: any) => (assert.ok(at > 0), row))
  await tell('say', { id: '1', channel: 'general', who: 'bob', body: 'hello' })
  await tell('say', { id: '2', channel: 'general', who: 'ann', body: 'again' })
  await tell('say', { id: '9', channel: 'random', who: 'bob', body: 'elsewhere' })
  assert.deepEqual(await last(), [{ channel: 'general', body: 'again', author: 'ann' }, { channel: 'random', body: 'elsewhere', author: 'bob' }])
  await tell('edit', { id: '2', body: 'once again' })
  assert.deepEqual((await last())[0], { channel: 'general', body: 'once again', author: 'ann' })
  // One that is not sent to everyone is not the last for everyone.
  await tell('say', { id: '3', channel: 'general', who: 'bob', body: 'not for ann', hiddenFrom: ['ann'] })
  assert.deepEqual((await last())[0], { channel: 'general', body: 'once again', author: 'ann' })
  await tell('unsay', { id: '2' })
  assert.deepEqual((await last())[0], { channel: 'general', body: 'hello', author: 'bob' })
  await tell('unsay', { id: '1' })
  assert.deepEqual(await last(), [{ channel: 'random', body: 'elsewhere', author: 'bob' }])
  assert.deepEqual(await tell('check'), [])
})

test('aggregate, first with values and where: who has the most points, the same one always where two have as many, and how many have a hundred', async () => {
  const { tell } = await world()
  await tell('score', { who: 'bob', game: 'g', points: 50 })
  await tell('score', { who: 'ann', game: 'g', points: 50 })
  // As many points: the one whose key is first, whoever came first.
  assert.deepEqual(await tell('top'), [{ game: 'g', leader: 'ann', points: 50, players: 2, strong: 0 }])
  await tell('score', { who: 'bob', points: 70 })
  assert.deepEqual(await tell('top'), [{ game: 'g', leader: 'bob', points: 70, players: 2, strong: 0 }])
  await tell('score', { who: 'bob', points: 10 })
  assert.deepEqual(await tell('top'), [{ game: 'g', leader: 'ann', points: 50, players: 2, strong: 0 }])
  assert.deepEqual(await tell('high'), [])
  await tell('score', { who: 'cy', game: 'g', points: 120 })
  assert.deepEqual(await tell('high'), [{ game: 'g', n: 1, rows: 1 }])
  assert.deepEqual(await tell('top'), [{ game: 'g', leader: 'cy', points: 120, players: 3, strong: 1 }])
  await tell('score', { who: 'cy', points: 90 })
  assert.deepEqual(await tell('high'), [])
  await tell('unscore', { who: 'cy' })
  await tell('unscore', { who: 'ann' })
  assert.deepEqual(await tell('top'), [{ game: 'g', leader: 'bob', points: 10, players: 1, strong: 0 }])
  // To another game: the one it left has no row, and the other has.
  await tell('score', { who: 'bob', game: 'h', points: 10 })
  assert.deepEqual(await tell('top'), [{ game: 'h', leader: 'bob', points: 10, players: 1, strong: 0 }])

  await tell('score', { who: 'ann', game: 'h', points: 10 })
  await tell('score', { who: 'dee', game: 'h', points: 300 })
  assert.deepEqual(await tell('top'), [{ game: 'h', leader: 'dee', points: 300, players: 3, strong: 1 }])
  await tell('unscore', { who: 'dee' })
  await tell('score', { who: 'cy', game: 'k', points: 200 })
  await tell('say', { id: '1', channel: 'general', who: 'bob', body: 'hello' })
  // Columns named `place`, `n` and `rows`, as a query of the package's own might name what it asks for besides.
  await tell('lap', { id: 'b', track: 'ring', ms: 90 })
  await tell('lap', { id: 'a', track: 'ring', ms: 90 })
  await tell('lap', { id: 'c', track: 'ring', ms: 80 })
  assert.deepEqual(await tell('fastest'), [{ track: 'ring', place: 'c', n: 80 }])
  await tell('unlap', { id: 'c' })
  assert.deepEqual(await tell('fastest'), [{ track: 'ring', place: 'a', n: 90 }])
  const before = [await tell('top'), await tell('latest'), await tell('fastest'), await tell('high')]
  await tell('spoil first')
  assert.deepEqual((await tell('check')).map((d: any) => d.table).sort(), ['fastest', 'high', 'latest', 'top', 'top'])
  assert.equal((await tell('rebuild')).written, 5)
  assert.deepEqual([await tell('top'), await tell('latest'), await tell('fastest'), await tell('high')], before)
  assert.deepEqual(before[3], [{ game: 'k', n: 1, rows: 1 }])
  assert.deepEqual(before[0], [{ game: 'h', leader: 'ann', points: 10, players: 2, strong: 0 }, { game: 'k', leader: 'cy', points: 200, players: 1, strong: 1 }])
})

test('whom a row is sent to is said where it is made: a row made again for fewer is no longer in what is worked out for everyone', async () => {
  const { tell } = await world()
  await tell('say', { id: '1', channel: 'general', who: 'bob', body: 'hello' })
  assert.deepEqual(await tell('sizes'), [{ channel: 'general', messages: 1 }])
  assert.deepEqual((await tell('talks')).map((t: any) => t.userId), ['ann', 'bob'])
  await tell('hide', { id: '1', from: ['ann'] })
  assert.deepEqual(await tell('sizes'), [])
  assert.deepEqual(await tell('latest'), [])
  assert.deepEqual(await tell('talks'), [talk('bob', 'hello', 0)])
  assert.deepEqual(await tell('check'), [])
})

for (const quick of [true, false]) {
  test(`materialize: each member's last message and unread count of a channel, ${quick ? 'a message added without asking for all of them' : 'always worked out whole'}`, async () => {
    const { tell } = await world()
    await tell('quick', { on: quick })
    await tell('say', { id: '1', channel: 'general', who: 'bob', body: 'hello' })
    await tell('say', { id: '2', channel: 'general', who: 'bob', body: 'anyone?' })
    assert.deepEqual(await tell('talks'), [talk('ann', 'anyone?', 2), talk('bob', 'anyone?', 0)])
    await tell('edit', { id: '2', body: 'anyone there?' })
    assert.deepEqual(await tell('talks'), [talk('ann', 'anyone there?', 2), talk('bob', 'anyone there?', 0)])
    await tell('say', { id: '3', channel: 'general', who: 'bob', body: 'not for ann', hiddenFrom: ['ann'] })
    assert.deepEqual(await tell('talks'), [talk('ann', 'anyone there?', 2), talk('bob', 'not for ann', 0)])
    await tell('read', { channel: 'general', who: 'ann' })
    assert.deepEqual((await tell('talks'))[0], talk('ann', 'anyone there?', 0))
    await tell('say', { id: '4', channel: 'general', who: 'ann', body: 'mine' })
    await tell('say', { id: '5', channel: 'general', who: 'bob', body: 'again' })
    assert.deepEqual(await tell('talks'), [talk('ann', 'again', 1), talk('bob', 'again', 1)])
    await tell('unsay', { id: '5' })
    await tell('unsay', { id: '2' })
    assert.deepEqual(await tell('talks'), [talk('ann', 'mine', 0), talk('bob', 'mine', 1)])
    // Many in one transaction are one working out for each member.
    await tell('say many', { id: 'x', channel: 'general', who: 'bob', rows: 30 })
    assert.deepEqual(await tell('talks'), [talk('ann', 'line 29', 30), talk('bob', 'line 29', 1)])
    await tell('leave', { who: 'ann' })
    assert.deepEqual(await tell('talks'), [talk('bob', 'line 29', 1)])
    await tell('join', { who: 'ann' })
    assert.deepEqual((await tell('talks'))[0], talk('ann', 'line 29', 30))
    assert.deepEqual(await tell('check'), [])
  })
}

test('a change `onChange` threw on is told again later, when more has changed: what is added to a held row is then worked out whole', async () => {
  const { tell } = await world()
  await tell('say', { id: '1', channel: 'general', who: 'bob', body: 'hello' })
  await tell('fail', { times: 2 })
  // The edit is kept for later, and the message after it behind it: by then the table has both.
  await tell('edit', { id: '1', body: 'hello there' })
  await tell('say', { id: '2', channel: 'general', who: 'bob', body: 'anyone?' })
  for (const end = Date.now() + 5000; (await tell('talks'))[0]?.last !== 'anyone?'; await new Promise((r) => setTimeout(r, 20))) assert.ok(Date.now() < end)
  assert.deepEqual(await tell('talks'), [talk('ann', 'anyone?', 2), talk('bob', 'anyone?', 0)])
  assert.deepEqual(await tell('check'), [])
})

test('worked out in the workspace and copied to each person\'s own actor: a list of channels out of every workspace', async () => {
  const { ask, tell, comes } = await world()
  for (const who of ['ann', 'bob']) await ask('workspace/b/join', { who })
  await tell('say', { id: '1', channel: 'general', who: 'bob', body: 'hello' })
  await tell('say', { id: '2', channel: 'general', who: 'bob', body: 'not for ann', hiddenFrom: ['ann'] })
  await ask('workspace/b/say', { id: '1', channel: 'random', who: 'ann', body: 'here' })
  const mine = (workspace: string, channel: string, last: string, unread: number) => ({ workspace, channel, last, unread })
  await comes('person/ann/talks', [mine('a', 'general', 'hello', 1), mine('b', 'random', 'here', 0)])
  await comes('person/bob/talks', [mine('a', 'general', 'not for ann', 0), mine('b', 'random', 'here', 1)])
  await tell('read', { channel: 'general', who: 'ann' })
  await comes('person/ann/talks', [mine('a', 'general', 'hello', 0), mine('b', 'random', 'here', 0)])
  await tell('unsay', { id: '1' })
  await comes('person/ann/talks', [mine('b', 'random', 'here', 0)])
  await tell('say', { id: '3', channel: 'general', who: 'bob', body: 'back' })
  await tell('leave', { who: 'ann' })
  await comes('person/ann/talks', [mine('b', 'random', 'here', 0)])
  await tell('join', { who: 'ann' })
  await comes('person/ann/talks', [mine('a', 'general', 'back', 1), mine('b', 'random', 'here', 0)])
})

test('a device is sent what is worked out as rows, and what was spoiled is found and worked out again', async () => {
  const { w, tell } = await world()
  await tell('say', { id: 'm', channel: 'general', who: 'bob', body: 'hello' })
  await tell('react', { id: 'm', who: 'bob', emoji: '+' })
  await tell('task', { id: '1', list: 'now' })
  const heard: any[] = []
  const ws = new WebSocket(`ws://${w.at}/sync/workspace/a?as=ann`)
  ws.addEventListener('message', (e) => heard.push(JSON.parse(e.data as string)))
  await new Promise((open, no) => (ws.addEventListener('open', open), ws.addEventListener('error', no)))
  ws.send(JSON.stringify({ type: 'hello', contract: await tell('digest'), client: 'd', account: 'ann', actor: null, cursor: null, syncedIdentity: null }))
  const until = async (is: () => boolean) => {
    for (const end = Date.now() + 5000; !is(); await new Promise((r) => setTimeout(r, 5))) assert.ok(Date.now() < end, JSON.stringify(heard))
  }
  const of = (table: string) => heard.flatMap((m) => (m.type === 'changes' ? m.changes : [])).filter((c) => c.table === table).map((c) => c.values)
  await until(() => of('progress').length === 1)
  assert.deepEqual(of('talks'), [{ channel: 'general', user_id: 'ann', last: 'hello', unread: 1 }])
  assert.deepEqual(of('progress'), [{ list: 'now', done: 0, total: 1 }])
  // The counts of a message are sent with it, where its channel is asked for.
  ws.send(JSON.stringify({ type: 'ask', request: 1, table: 'messages', partition: 'general' }))
  await until(() => heard.some((m) => m.type === 'page'))
  assert.deepEqual(heard.find((m) => m.type === 'page').rows.map((r: any) => r.table), ['messages', 'reactions', 'reaction_counts'])
  ws.close()

  const before = [await tell('counts'), await tell('talks'), await tell('progress'), await tell('sizes')]
  await tell('spoil')
  assert.deepEqual((await tell('check')).map((d: any) => d.table).sort(), ['progress', 'reaction_counts', 'sizes', 'talks'])
  assert.equal((await tell('rebuild')).written, 4)
  assert.deepEqual([await tell('counts'), await tell('talks'), await tell('progress'), await tell('sizes')], before)
  assert.deepEqual(await tell('check'), [])
})

test('what it costs: rows read and written, and all of it worked out again', async () => {
  const { w, tell } = await world()
  const out: Record<string, unknown>[] = []
  const cost = async (what: string, body: () => Promise<unknown>) => {
    await tell('cost')
    const began = performance.now()
    await body()
    out.push({ what, ms: Math.round(performance.now() - began), ...(await tell('cost')) })
  }
  await tell('say', { id: 'm', channel: 'general', who: 'ann', body: 'hello' })
  for (let from = 0; from < 6000; from += 2000) await tell('react many', { id: 'm', from, rows: 2000, emoji: '+' })
  await cost('a reaction, where 6,000 are of its kind', () => tell('react', { id: 'm', who: 'bob', emoji: '+' }))
  await tell('score many', { game: 'g', rows: 5000 })
  await cost('a score, where 5,000 play the game: how many play, who leads, how many have a hundred', () => tell('score', { who: 'ann', game: 'g', points: 5 }))
  await tell('lap many', { track: 'ring', rows: 5000 })
  await cost('a lap, where the track has 5,000: the fastest, with no index', () => tell('lap', { id: 'slow', track: 'ring', ms: 9000 }))
  await tell('index laps')
  await cost('a lap, where the track has 5,000: the fastest, with an index on track, ms, id', () => tell('lap', { id: 'slower', track: 'ring', ms: 9001 }))
  await cost('the fastest lap of them deleted, with the index', () => tell('unlap', { id: 'l00000' }))
  await tell('join many', { rows: 48 })
  for (let from = 0; from < 10; from++) await tell('say many', { id: `x${from}-`, channel: 'general', who: 'bob', rows: 1000 })
  for (const quick of [false, true]) {
    await tell('quick', { on: quick })
    const how = quick ? 'added to what is held' : 'worked out whole'
    await cost(`a message, to 50 members with 10,000 unread each: ${how}`, () => tell('say', { id: `one ${how}`, channel: 'general', who: 'bob', body: 'one more' }))
  }
  await tell('read all', { channel: 'general' })
  for (const quick of [false, true]) {
    await tell('quick', { on: quick })
    const how = quick ? 'added to what is held' : 'worked out whole'
    await cost(`a message, to 50 members who have read it all: ${how}`, () => tell('say', { id: `two ${how}`, channel: 'general', who: 'bob', body: 'and another' }))
  }
  assert.deepEqual(await tell('check'), [])
  console.table(out)

  // Many small groups: a list for each task.
  const rss = () => Math.round(Number(execFileSync('ps', ['-o', 'rss=', '-p', String(w.process!.pid)]).toString()) / 1024)
  const again: Record<string, unknown>[] = []
  let tasks = 0
  for (const upTo of [10_000, 100_000]) {
    for (; tasks < upTo; tasks += 5000) await tell('task many', { from: tasks, rows: 5000 })
    await tell('empty')
    const before = rss()
    await tell('cost')
    const { written, ms } = await tell('rebuild')
    again.push({ 'rows worked out again': written, ms, ...(await tell('cost')), 'memory before, MB': before, 'after, MB': rss() })
    assert.equal(written, upTo)
  }
  console.table(again)
})
