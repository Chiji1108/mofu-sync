import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Host, heard as read, plain } from '../../durable-objects/test/host.ts'

// A trial of rows worked out from other rows, in workerd: written with what an app's server is given, and synced as any rows.

const all: Host[] = []
const world = async () => {
  const w = new Host(mkdtempSync(join(tmpdir(), 'mofu-')), {
    entry: new URL('./app.ts', import.meta.url).pathname,
    actors: { WORKSPACES: 'WorkspaceActor', PEOPLE: 'PersonActor', WRONG: 'WrongActor' },
    flags: ['nodejs_compat'],
  })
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
  assert.deepEqual(await tell('counts'), [
    { messageId: 'm', emoji: '!', count: 1 },
    { messageId: 'm', emoji: '+', count: 2 },
  ])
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
  assert.deepEqual(await tell('progress'), [
    { list: 'later', done: 1, total: 1 },
    { list: 'now', done: 0, total: 2 },
  ])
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
  assert.deepEqual(await last(), [
    { channel: 'general', body: 'again', author: 'ann' },
    { channel: 'random', body: 'elsewhere', author: 'bob' },
  ])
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
  assert.deepEqual((await tell('check')).map((d: any) => d.table).sort(), ['fastest', 'high', 'latest', 'records', 'top', 'top'])
  assert.equal((await tell('rebuild')).written, 6)
  assert.deepEqual([await tell('top'), await tell('latest'), await tell('fastest'), await tell('high')], before)
  assert.deepEqual(before[3], [{ game: 'k', n: 1, rows: 1 }])
  assert.deepEqual(before[0], [
    { game: 'h', leader: 'ann', points: 10, players: 2, strong: 0 },
    { game: 'k', leader: 'cy', points: 200, players: 1, strong: 1 },
  ])
})

test('the first rows of a group, each a row of its own: the last three messages of a channel, as they come, change and go', async () => {
  const { tell } = await world()
  const said = async () => (await tell('recent')).map((r: any) => r.id).join(' ')
  for (const id of ['1', '2', '3']) await tell('say', { id, channel: 'general', who: 'bob', body: `line ${id}` })
  assert.equal(await said(), '3 2 1')
  const written = await tell('written', { table: 'recent' })
  // One more: a row made, and the one that is no longer among them deleted. The two between are the rows they were.
  await tell('say', { id: '4', channel: 'general', who: 'bob', body: 'line 4' })
  assert.equal(await said(), '4 3 2')
  assert.deepEqual((await tell('written', { table: 'recent' })).filter((v: number) => written.includes(v)).length, 2)
  await tell('edit', { id: '3', body: 'line three' })
  assert.deepEqual(await tell('recent'), [
    { channel: 'general', id: '4', body: 'line 4' },
    { channel: 'general', id: '3', body: 'line three' },
    { channel: 'general', id: '2', body: 'line 2' },
  ])
  // One that is not sent to everyone is not among them, and one deleted makes room for the one before.
  await tell('say', { id: '5', channel: 'general', who: 'bob', body: 'not for ann', hiddenFrom: ['ann'] })
  assert.equal(await said(), '4 3 2')
  await tell('unsay', { id: '3' })
  assert.equal(await said(), '4 2 1')
  await tell('say', { id: '9', channel: 'random', who: 'ann', body: 'elsewhere' })
  assert.equal(await said(), '4 2 1 9')
  assert.deepEqual(await tell('check'), [])

  const before = await tell('recent')
  await tell('spoil recent')
  assert.deepEqual(
    (await tell('check'))
      .filter((d: any) => d.table === 'recent')
      .map((d: any) => d.key.id)
      .sort(),
    ['1', '2', 'ghost'],
  )
  await tell('rebuild')
  assert.deepEqual(await tell('recent'), before)
  assert.deepEqual(await tell('check'), [])
  for (const id of ['4', '2', '1']) await tell('unsay', { id })
  assert.equal(await said(), '9')
})

test('the first rows of a group, where two are alike in the order: the one whose key is first, and a row that moves in the order', async () => {
  const { tell } = await world()
  for (let i = 0; i < 102; i++) await tell('lap', { id: `l${String(i).padStart(3, '0')}`, track: 'ring', ms: 100 })
  const held = async () => (await tell('podium')).map((r: any) => r.lap)
  assert.deepEqual([(await held()).length, (await held()).at(-1)], [100, 'l099'])
  // A slower lap is not among them, and a faster one is, in the place of the last.
  await tell('relap', { id: 'l005', ms: 200 })
  assert.deepEqual([(await held()).includes('l005'), (await held()).at(-1)], [false, 'l100'])
  await tell('relap', { id: 'l101', ms: 50 })
  assert.deepEqual([(await held())[0], (await held()).at(-1), (await held()).length], ['l101', 'l099', 100])
  assert.deepEqual(await tell('check'), [])
})

test('the first rows of a group whose key has the column they are grouped by, and of rows that have a parent', async () => {
  const { tell } = await world()
  await tell('say', { id: 'm', channel: 'general', who: 'bob', body: 'hello' })
  for (const [who, emoji] of [
    ['ann', '+'],
    ['bob', '+'],
    ['bob', '!'],
  ])
    await tell('react', { id: 'm', who, emoji })
  assert.deepEqual(await tell('last reactions'), [
    { messageId: 'm', userId: 'bob', emoji: '!' },
    { messageId: 'm', userId: 'bob', emoji: '+' },
  ])
  await tell('unreact', { id: 'm', who: 'bob', emoji: '!' })
  assert.deepEqual(await tell('last reactions'), [
    { messageId: 'm', userId: 'ann', emoji: '+' },
    { messageId: 'm', userId: 'bob', emoji: '+' },
  ])
  assert.deepEqual(await tell('check'), [])
  // They are the message's, and are deleted with it.
  await tell('unsay', { id: 'm' })
  assert.deepEqual(await tell('last reactions'), [])
})

test('where a parent has no room for one row more, one of the first rows takes the place of another: the other is deleted first', async () => {
  const { tell } = await world()
  await tell('say', { id: 'm', channel: 'general', who: 'bob', body: 'hello' })
  // Two notes, the two kept of them and the text of both are 300 kB six times over that follow the message, and 2 MB may: one more is refused.
  for (const id of ['1', '2']) await tell('note', { id, message: 'm', size: 300_000 })
  await assert.rejects(tell('note', { id: '3', message: 'm', size: 300_000 }), /more would follow a row than is sent with it/)
  await tell('swap notes', { out: '1', id: '3', message: 'm', size: 300_000 })
  assert.deepEqual(await tell('passed over'), [])
  assert.deepEqual(await tell('last notes'), ['2', '3'])
  assert.deepEqual(await tell('check'), [])
})

const full = async () => {
  const w = await world()
  const { tell } = w
  await tell('say', { id: 'm', channel: 'general', who: 'bob', body: 'hello' })
  await tell('paper', { id: 'p', message: 'm', size: 800_000 })
  // A note is kept three times over: itself, among the last two, and in the text of them all. 0.8 MB and 0.9 MB follow the message.
  await tell('note', { id: '1', message: 'm', size: 300_000 })
  assert.deepEqual(await tell('passed over'), [])
  // This one has room, at 1.9 MB, and what is worked out of it has none.
  await tell('note', { id: '2', message: 'm', size: 200_000 })
  assert.deepEqual(await tell('passed over'), [
    'last_notes {"messageId":"m","id":"2"}: more would follow a row than is sent with it',
    'digests {"messageId":"m"}: more would follow a row than is sent with it',
  ])
  return w
}

test('a row that has room, and what is worked out of it has none: the row stands, what is worked out is as it was, and nothing waits', async () => {
  const { tell } = await full()
  // No row held is another than its rule says: the note that is still among the last two is there, and the text of the notes, which
  // would be of both, is not the text of one. What is worked out of that text has no row either.
  assert.deepEqual([await tell('last notes'), await tell('digests'), await tell('digest marks')], [['1'], [], []])
  assert.deepEqual(
    (await tell('check')).map((d: any) => d.table),
    ['last_notes', 'digests'],
  )
  assert.equal(await tell('waiting'), 0)
  // What is changed after it is told, of this message and of anything else.
  await tell('task', { id: 't', list: 'now' })
  await tell('react', { id: 'm', who: 'bob', emoji: '+' })
  assert.deepEqual(
    [await tell('progress'), await tell('counts')],
    [[{ list: 'now', done: 0, total: 1 }], [{ messageId: 'm', emoji: '+', count: 1 }]],
  )
  // Room made by what the rows are worked out of: they are worked out again with it.
  await tell('unnote', { id: '1' })
  assert.deepEqual(
    [await tell('last notes'), await tell('digests'), await tell('digest marks')],
    [['2'], [{ messageId: 'm', size: 200_000 }], [{ messageId: 'm', digests: 1 }]],
  )
  assert.deepEqual([await tell('check'), await tell('passed over')], [[], []])
})

test('room made by rows that nothing is worked out of touches nothing: what was passed over is found, and written where all is worked out again', async () => {
  const { tell } = await full()
  await tell('unpaper', { id: 'p' })
  assert.deepEqual(
    (await tell('check')).map((d: any) => d.table),
    ['last_notes', 'digests'],
  )
  assert.equal((await tell('rebuild')).written, 2)
  assert.deepEqual([await tell('last notes'), await tell('digests')], [['1', '2'], [{ messageId: 'm', size: 500_000 }]])
  assert.deepEqual([await tell('check'), await tell('passed over')], [[], []])
})

test('all of it worked out again where there is still no room: what can be written is, and the rest is told', async () => {
  const { tell } = await full()
  // The text of the notes that was held is deleted, and with the room of it the second of the last two notes is written.
  assert.equal((await tell('rebuild')).written, 1)
  assert.deepEqual(await tell('passed over'), ['digests {"messageId":"m"}: more would follow a row than is sent with it'])
  assert.deepEqual([await tell('last notes'), (await tell('check')).map((d: any) => d.table)], [['1', '2'], ['digests']])
})

test('a row worked out that is too large for a row, of a table with no parent: passed over, and written once it is smaller', async () => {
  const { tell } = await world()
  await tell('shout', { id: '1', channel: 'general', who: 'bob', size: 1_200_000 })
  assert.deepEqual(await tell('shouts'), [{ channel: 'general', size: 1_200_004 }])
  await tell('shout', { id: '2', channel: 'general', who: 'bob', size: 1_100_000 })
  assert.deepEqual(await tell('passed over'), ['shouts {"channel":"general"}: the row would be over 2,000,000 bytes'])
  // Not the text of the first alone: no row.
  assert.deepEqual([await tell('shouts'), await tell('waiting')], [[], 0])
  await tell('unsay', { id: '1' })
  assert.deepEqual(await tell('shouts'), [{ channel: 'general', size: 1_100_004 }])
  assert.deepEqual(await tell('check'), [])
})

test('a value over what SQLite itself holds is too large, as a row over its bound is, and not a mistake', async () => {
  const { tell } = await world()
  await assert.rejects(
    tell('shout', { id: '1', channel: 'general', who: 'bob', size: 16_000_000 }),
    /the row would be over 2,000,000 bytes/,
  )
  assert.deepEqual([await tell('shouts'), await tell('waiting')], [[], 0])
})

test('a mistake in a rule is not passed over: `onChange` waits, and is told again once the rule is mended', async () => {
  const { tell } = await world()
  await tell('shout', { id: '1', channel: 'general', who: 'bob', size: 10 })
  await tell('broken', { on: true })
  await tell('shout', { id: '2', channel: 'general', who: 'bob', size: 10 })
  assert.deepEqual(
    [await tell('shouts'), await tell('passed over'), (await tell('waiting')) > 0],
    [[{ channel: 'general', size: 14 }], [], true],
  )
  await tell('broken', { on: false })
  await tell('task', { id: 't', list: 'now' })
  for (const end = Date.now() + 5000; (await tell('waiting')) > 0; await new Promise((r) => setTimeout(r, 20)))
    assert.ok(Date.now() < end)
  assert.deepEqual(
    [await tell('shouts'), await tell('progress'), await tell('check')],
    [[{ channel: 'general', size: 28 }], [{ list: 'now', done: 0, total: 1 }], []],
  )
})

const LONG = 'L'.repeat(300)
/** A member with a long name, and a message so large that the row of their list of channels is too large with it. */
const tooLargeForOne = async () => {
  const w = await world()
  const { tell } = w
  await tell('join', { who: LONG })
  await tell('say', { id: '1', channel: 'general', who: 'bob', body: 'hello' })
  await tell('say', { id: '2', channel: 'general', who: 'bob', body: 'x'.repeat(1_999_700) })
  assert.equal((await tell('passed over')).filter((p: string) => p.startsWith('talks')).length, 1)
  return w
}
const of = (rows: any[], userId: string) =>
  rows.filter((t) => t.userId === userId).map((t) => [t.last.length > 20 ? 'large' : t.last, t.unread])

test('a row that is added to what is held, after one that could not be written: worked out whole, and not counted from the row of before', async () => {
  const { tell } = await tooLargeForOne()
  assert.deepEqual([of(await tell('talks'), LONG), of(await tell('talks'), 'ann')], [[], [['large', 2]]])
  await tell('say', { id: '3', channel: 'general', who: 'bob', body: 'after' })
  assert.deepEqual([of(await tell('talks'), LONG), of(await tell('talks'), 'ann')], [[['after', 3]], [['after', 3]]])
  assert.deepEqual(await tell('check'), [])
})

test('a row that could not be written is not in what is copied to another actor either', async () => {
  const { tell, ask, comes } = await tooLargeForOne()
  await comes(`person/${LONG}/talks`, [])
  await tell('say', { id: '3', channel: 'general', who: 'bob', body: 'after' })
  await comes(`person/${LONG}/talks`, [{ workspace: 'a', channel: 'general', last: 'after', unread: 3 }])
  assert.equal((await ask('person/ann/talks')).length, 1)
})

test('rows made again for whom their rule says now, where one of them cannot be written: it is deleted, and not left for those of before', async () => {
  const { tell } = await tooLargeForOne()
  await tell('unsay', { id: '2' })
  await tell('say', { id: '4', channel: 'general', who: 'bob', body: 'x'.repeat(1_999_700) })
  await tell('unsay', { id: '4' })
  // Held again, for the one it is of. Now the rule says everyone, and the row has become too large.
  assert.deepEqual(of(await tell('talks'), LONG), [['hello', 1]])
  await tell('quick', { on: false })
  await tell('say', { id: '5', channel: 'random', who: 'bob', body: 'x'.repeat(1_999_700) })
  await tell('passed over')
  await tell('wide', { on: true })
  await tell('rebuild')
  assert.deepEqual((await tell('seen', { who: 'ann' })).map((u: string) => u.slice(0, 3)).sort(), [
    'LLL',
    'ann',
    'ann',
    'bob',
    'bob',
  ])
  assert.deepEqual(
    (await tell('check')).map((d: any) => [d.key.channel, d.key.userId.slice(0, 3), d.held ?? null]),
    [['random', 'LLL', null]],
  )
  await tell('wide', { on: false })
})

test('one of the first rows takes the place of another and cannot be written: the other is deleted all the same, and fewer are held', async () => {
  const { tell } = await world()
  await tell('say', { id: 'm', channel: 'general', who: 'ann', body: 'hello' })
  await tell('paper', { id: 'p', message: 'm', size: 1_200_000 })
  for (const id of ['1', '2']) await tell('note', { id, message: 'm', size: 100_000 })
  assert.deepEqual(
    [await tell('last notes'), await tell('digests'), await tell('passed over')],
    [['1', '2'], [{ messageId: 'm', size: 200_000 }], []],
  )
  await tell('note', { id: '3', message: 'm', size: 160_000 })
  // Of the last two notes, 2 and 3, the one that could be written is held; 1 is not among them, and is not held.
  assert.deepEqual([await tell('last notes'), await tell('digests'), await tell('waiting')], [['2'], [], 0])
  assert.deepEqual(
    (await tell('check')).map((d: any) => `${d.table} ${d.held ? 'held' : 'missing'}`),
    ['last_notes missing', 'digests missing'],
  )
  await tell('unpaper', { id: 'p' })
  await tell('rebuild')
  assert.deepEqual(
    [await tell('last notes'), await tell('digests'), await tell('check')],
    [['2', '3'], [{ messageId: 'm', size: 360_000 }], []],
  )
})

test('the first rows of a group, after the rule says more of them or fewer: found, and made or deleted', async () => {
  const { tell } = await world()
  for (const id of ['1', '2', '3', '4', '5']) await tell('say', { id, channel: 'general', who: 'bob', body: `line ${id}` })
  const said = async () => (await tell('recent')).map((r: any) => r.id).join(' ')
  assert.equal(await said(), '5 4 3')
  assert.deepEqual(await tell('relimit', { limit: 5 }), [
    ['2', 'missing'],
    ['1', 'missing'],
  ])
  assert.equal(await tell('relimit', { limit: 5, rebuild: true }), 2)
  assert.equal(await said(), '5 4 3 2 1')
  assert.deepEqual(await tell('relimit', { limit: 2 }), [
    ['3', 'not among them'],
    ['2', 'not among them'],
    ['1', 'not among them'],
  ])
  assert.equal(await tell('relimit', { limit: 2, rebuild: true }), 3)
  assert.equal(await said(), '5 4')
  assert.deepEqual(await tell('relimit', { limit: 2 }), [])
})

test('columns that hold a list and a date are compared by what they hold, and an expression may have the name of a column of the table read', async () => {
  const { tell } = await world()
  await tell('lap', { id: 'a', track: 'ring', ms: 90, at: 7, tags: ['wet', 'night'], day: 86_400_000 })
  const record = [{ track: 'ring', holder: 'a', at: 180, seen: 7, tags: ['wet', 'night'], day: '1970-01-02T00:00:00.000Z' }]
  assert.deepEqual(await tell('records'), record)
  const [written] = await tell('written', { table: 'records' })
  // A slower lap touches the track, and its record is the row it was: it is not written again.
  await tell('lap', { id: 'b', track: 'ring', ms: 95, at: 8, tags: ['dry'], day: 0 })
  assert.deepEqual(await tell('written', { table: 'records' }), [written])
  assert.deepEqual(await tell('check'), [])
  assert.equal((await tell('rebuild')).written, 0)
  // Worked out again in one reading, where `at` is asked for beside the column of that name.
  await tell('spoil first')
  assert.equal((await tell('rebuild')).written, 2)
  assert.deepEqual(await tell('records'), record)
  await tell('lap', { id: 'c', track: 'ring', ms: 80 })
  assert.deepEqual(await tell('records'), [{ track: 'ring', holder: 'c', at: 160, seen: null, tags: null, day: null }])
})

test('a rule that cannot be kept is refused where the rules are said', async () => {
  const { tell } = await world()
  assert.deepEqual(await tell('refused'), [
    'the rows of "fastest": "track" is grouped by a column that may hold nothing, and a key holds something',
    'the rows of "fastest": a column is said in `values` and in `first`',
    'the rows of "fastest": `groupBy` says the columns of its key, track, and no others',
    '"progress" is worked out of "reactions", whose rows are deleted with their parent and nothing is told of it: so it has the same parent, "messages"',
    '"stuck" has "progress" as its parent, whose rows are worked out and deleted as they are no longer so: only what is worked out has such a parent',
    'two rules keep their rows in one table',
  ])
})

test('an actor whose `write` lets a device write a table that is worked out does not start', async () => {
  const { ask } = await world()
  await assert.rejects(ask('wrong/anyone/counts'), /Only the server may write derived table "item_counts"/)
})

test("a table is written by one writer, and is not the copy of another actor's table too: such an actor does not start", async () => {
  const { ask } = await world()
  await assert.rejects(ask('wrong/twice/counts'), /Only one writer or copy may own .item_counts./)
  await assert.rejects(ask('wrong/copied/counts'), /Only one writer or copy may own .my_talks./)
})

test('an `onChange` or a writer that is asynchronous is refused, beside other writers too: nothing of any of them is kept, and the change waits', async () => {
  const { ask } = await world()
  for (const as of ['asynchronous', 'promise', 'asynchronous writer']) {
    await ask(`wrong/${as}/add`, { id: '1', kind: 'pen' })
    // The row stands; what the writer before wrote for it is undone with the rest.
    assert.deepEqual(
      [as, await ask(`wrong/${as}/items`), await ask(`wrong/${as}/counts`), await ask(`wrong/${as}/waiting`)],
      [as, 1, [], 1],
    )
  }
})

test('the second of two writers throws: what the first wrote is undone, and both are told again, once', async () => {
  const { ask } = await world()
  const to = (what: string, about: object = {}) => ask(`wrong/stumbling/${what}`, about)
  await to('add', { id: '1', kind: 'pen' })
  assert.deepEqual([await to('counts'), await to('waiting')], [[{ kind: 'pen', count: 1 }], 0])
  await to('stumble', { times: 1_000_000 })
  await to('add', { id: '2', kind: 'pen' })
  assert.deepEqual([await to('items'), await to('counts'), await to('waiting')], [2, [{ kind: 'pen', count: 1 }], 1])
  await to('stumble', { times: 0 })
  await to('add', { id: '3', kind: 'ink' })
  for (const end = Date.now() + 5000; (await to('waiting')) > 0; await new Promise((r) => setTimeout(r, 20)))
    assert.ok(Date.now() < end)
  assert.deepEqual(
    (await to('counts')).sort((a: any, b: any) => a.kind.localeCompare(b.kind)),
    [
      { kind: 'ink', count: 1 },
      { kind: 'pen', count: 2 },
    ],
  )
})

test('a rule that says otherwise whom its rows are sent to: the rows made before are found, and made again', async () => {
  const { tell } = await world()
  await tell('say', { id: '1', channel: 'general', who: 'bob', body: 'hello' })
  assert.deepEqual(await tell('seen', { who: 'ann' }), ['ann'])
  await tell('wide', { on: true })
  assert.deepEqual(
    await tell('check'),
    ['ann', 'bob'].map((userId) => ({
      table: 'talks',
      key: { channel: 'general', userId },
      held: talk(userId, 'hello', userId === 'ann' ? 1 : 0),
      now: { last: 'hello', unread: userId === 'ann' ? 1 : 0 },
      sentTo: { held: { visibleTo: [userId] }, now: { hiddenFrom: [] } },
    })),
  )
  assert.equal((await tell('rebuild')).written, 2)
  assert.deepEqual(await tell('seen', { who: 'ann' }), ['ann', 'bob'])
  assert.deepEqual(await tell('check'), [])
  // And back: each is sent to the one it is of.
  await tell('wide', { on: false })
  assert.equal((await tell('check')).length, 2)
  assert.equal((await tell('rebuild')).written, 2)
  assert.deepEqual(await tell('seen', { who: 'ann' }), ['ann'])
  assert.deepEqual(await tell('talks'), [talk('ann', 'hello', 1), talk('bob', 'hello', 0)])
})

test('whom a row is sent to is said where it is made: a row made again for fewer is no longer in what is worked out for everyone', async () => {
  const { tell } = await world()
  await tell('say', { id: '1', channel: 'general', who: 'bob', body: 'hello' })
  assert.deepEqual(await tell('sizes'), [{ channel: 'general', messages: 1 }])
  assert.deepEqual(
    (await tell('talks')).map((t: any) => t.userId),
    ['ann', 'bob'],
  )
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
  for (const end = Date.now() + 5000; (await tell('talks'))[0]?.last !== 'anyone?'; await new Promise((r) => setTimeout(r, 20)))
    assert.ok(Date.now() < end)
  assert.deepEqual(await tell('talks'), [talk('ann', 'anyone?', 2), talk('bob', 'anyone?', 0)])
  assert.deepEqual(await tell('check'), [])
})

test("worked out in the workspace and copied to each person's own actor: a list of channels out of every workspace", async () => {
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
  ws.binaryType = 'arraybuffer'
  ws.addEventListener('message', (e) => heard.push(read(e)))
  await new Promise((open, no) => (ws.addEventListener('open', open), ws.addEventListener('error', no)))
  ws.send(
    plain.fromDevice({
      type: 'hello',
      contract: await tell('digest'),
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
  const of = (table: string) =>
    heard
      .flatMap((m) => (m.type === 'changes' ? m.changes : []))
      .filter((c) => c.table === table)
      .map((c) => c.values)
  await until(() => of('progress').length === 1)
  assert.deepEqual(of('talks'), [{ channel: 'general', userId: 'ann', last: 'hello', unread: 1 }])
  assert.deepEqual(of('progress'), [{ list: 'now', done: 0, total: 1 }])
  // The counts of a message are sent with it, where its channel is asked for.
  ws.send(plain.fromDevice({ type: 'ask', request: 1, table: 'messages', partition: 'general' }))
  await until(() => heard.some((m) => m.type === 'page'))
  assert.deepEqual(
    heard.find((m) => m.type === 'page').rows.map((r: any) => r.table),
    ['messages', 'reactions', 'reaction_counts', 'last_reactions'],
  )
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
  await cost('a score, where 5,000 play the game: how many play, who leads, how many have a hundred', () =>
    tell('score', { who: 'ann', game: 'g', points: 5 }),
  )
  await tell('lap many', { track: 'ring', rows: 5000 })
  await cost('a lap, where the track has 5,000: the fastest, with no index', () =>
    tell('lap', { id: 'slow', track: 'ring', ms: 9000 }),
  )
  await tell('index laps')
  await cost('a lap, where the track has 5,000: the fastest, with an index on track, ms, id', () =>
    tell('lap', { id: 'slower', track: 'ring', ms: 9001 }),
  )
  await cost('the fastest lap of them deleted, with the index', () => tell('unlap', { id: 'l00000' }))
  await cost('a lap that is not among the hundred fastest, with the index', () =>
    tell('lap', { id: 'slowest', track: 'ring', ms: 9002 }),
  )
  await cost('a lap that is among the hundred fastest, with the index', () => tell('lap', { id: 'quick', track: 'ring', ms: 1 }))
  await tell('join many', { rows: 48 })
  for (let from = 0; from < 10; from++) await tell('say many', { id: `x${from}-`, channel: 'general', who: 'bob', rows: 1000 })
  for (const quick of [false, true]) {
    await tell('quick', { on: quick })
    const how = quick ? 'added to what is held' : 'worked out whole'
    await cost(`a message, to 50 members with 10,000 unread each: ${how}`, () =>
      tell('say', { id: `one ${how}`, channel: 'general', who: 'bob', body: 'one more' }),
    )
  }
  await tell('read all', { channel: 'general' })
  for (const quick of [false, true]) {
    await tell('quick', { on: quick })
    const how = quick ? 'added to what is held' : 'worked out whole'
    await cost(`a message, to 50 members who have read it all: ${how}`, () =>
      tell('say', { id: `two ${how}`, channel: 'general', who: 'bob', body: 'and another' }),
    )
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
