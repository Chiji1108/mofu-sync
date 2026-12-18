import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import fc from 'fast-check'
import { Core, type Changes, type Connection, type Operation, type Options, type Page } from '../src/index.ts'
import { nodeSql } from './node.ts'

// What follows a row is counted with it, in the bytes it is sent in, so that no more follows one than is sent with it.

const text = (name: string) => ({ name, type: 'text' as const, nullable: false, representation: 'value' as const })
const tables = (more: ReturnType<typeof text>[] = []) => [
  { name: 'posts', key: ['id'], paged: true, columns: [text('id'), text('body')] },
  { name: 'comments', key: ['id'], paged: false, columns: [text('id'), text('post'), text('body'), ...more], parent: { table: 'posts', by: ['post'] } },
  { name: 'marks', key: ['comment', 'who'], paged: false, columns: [text('comment'), text('who'), text('mark')], parent: { table: 'comments', by: ['comment'] } },
]
const make = (more: Partial<Options> = {}) => {
  const db = new DatabaseSync(':memory:')
  db.exec(`create table posts (id text primary key not null, body text not null);
    create table comments (id text primary key not null, post text not null, body text not null default 'said by default', lang text not null default 'en');
    create table marks (comment text not null, who text not null, mark text not null, primary key (comment, who));`)
  const awake = (now: Partial<Options> = {}) => {
    const core = new Core({ sql: nodeSql(db), manifest: { actor: 'forum', tables: tables() }, newActorId: () => 'actor', now: () => 0, ...more, ...now })
    core.start()
    return core
  }
  return { db, awake, core: awake() }
}
const connect = (core: Core, client = 'a') => {
  const sent: string[] = []
  const line: Connection = { client, identity: 'alice', place: null, send: (m) => void sent.push(JSON.stringify(m)), close: () => {} }
  core.hello(line, { type: 'hello', contract: '', client, account: 'alice', actor: null, cursor: null, syncedIdentity: 'alice' })
  const read = () => sent.splice(0).map((m) => JSON.parse(m) as Changes | Page)
  return { line, read, sent }
}
const bytes = (x: unknown) => Buffer.byteLength(JSON.stringify(x)) + 1
/** The rows a page of one post carries after it, as bytes. */
const pageOf = (core: Core, post: string) => {
  const a = connect(core, `p${Math.random()}`)
  a.read()
  core.ask(a.line, { type: 'ask', request: 1, table: 'posts', keys: [[post]] })
  const page = a.read().find((m) => m.type === 'page') as Page
  core.closed(a.line)
  return { whole: Buffer.byteLength(JSON.stringify(page)), following: page.rows.slice(1).reduce((n, r) => n + bytes(r), 0), first: page.rows[0] && bytes(page.rows[0]) }
}
/** What is kept agrees with itself: with each row what follows it, as each of those was counted. */
const agrees = (db: DatabaseSync) => {
  const all = (q: string) => db.prepare(q).all() as { id: string; b: number | null; f: number | null }[]
  for (const c of all('select id, _mofu_following as f from comments')) assert.equal(c.f ?? 0, (db.prepare('select coalesce(sum(_mofu_bytes), 0) as n from marks where comment = ?').get(c.id) as { n: number }).n, `comment ${c.id}`)
  for (const p of all('select id, _mofu_following as f from posts')) assert.equal(p.f ?? 0, (db.prepare('select coalesce(sum(_mofu_bytes + coalesce(_mofu_following, 0)), 0) as n from comments where post = ?').get(p.id) as { n: number }).n, `post ${p.id}`)
}
const following = (db: DatabaseSync, post: string) => ((db.prepare('select _mofu_following as f from posts where id = ?').get(post) as { f: number | null } | undefined)?.f ?? 0)

test('with a row is kept the bytes of all that follows it, as a page sends them, through every kind of write', () => {
  const id = fc.constantFrom('a', 'b', 'c')
  const body = fc.string({ maxLength: 12, unit: fc.constantFrom('a', 'あ', '"', '\u0001', '😀') })
  const step = fc.oneof(
    fc.record({ do: fc.constant('post'), id, body }), fc.record({ do: fc.constant('comment'), id, post: id, body: fc.option(body, { nil: undefined }) }),
    fc.record({ do: fc.constant('mark'), comment: id, who: id, mark: body }), fc.record({ do: fc.constant('edit'), table: fc.constantFrom('posts', 'comments'), id, body }),
    fc.record({ do: fc.constant('remark'), comment: id, who: id, mark: body }), fc.record({ do: fc.constant('delete'), table: fc.constantFrom('posts', 'comments'), id }),
    fc.record({ do: fc.constant('unmark'), comment: id, who: id }), fc.record({ do: fc.constant('restart'), id, body }),
  ) as fc.Arbitrary<any>
  let counted = 0
  fc.assert(fc.property(fc.array(step, { maxLength: 60 }), (steps) => {
    const { db, core } = make()
    let gen = 0
    core.insert('posts', { id: 'a', body: 'first' }, 'p')
    core.insert('comments', { id: 'a', post: 'a' }, 'c')
    for (const s of steps) {
      try {
        if (s.do === 'post') core.insert('posts', { id: s.id, body: s.body }, `g${gen++}`)
        else if (s.do === 'comment') core.insert('comments', { id: s.id, post: s.post, ...(s.body !== undefined && { body: s.body }) }, `g${gen++}`)
        else if (s.do === 'mark') core.insert('marks', { comment: s.comment, who: s.who, mark: s.mark }, `g${gen++}`)
        else if (s.do === 'edit') core.update(s.table, [s.id], { body: s.body })
        else if (s.do === 'remark') core.update('marks', [s.comment, s.who], { mark: s.mark })
        else if (s.do === 'delete') core.delete(s.table, [s.id])
        else if (s.do === 'unmark') core.delete('marks', [s.comment, s.who])
        else core.restartColumns('comments', [s.id], { body: s.body })
      } catch (e) {
        // No such row, or one that is there already.
        if (!/has no row|was gone|was rejected/.test(String(e))) throw e
      }
      agrees(db)
      for (const p of ['a', 'b', 'c']) {
        const kept = following(db, p)
        assert.equal(kept, pageOf(core, p).following, `post ${p}`)
        if (kept > 0) counted++
      }
    }
  }), { numRuns: Number(process.env.RUNS ?? 300) })
  assert.ok(counted > 1000, `${counted} times something followed a post`)
})

test('counting what follows a row is no write of the row: its version stands, and nobody is sent it', () => {
  const { db, core } = make()
  core.insert('posts', { id: 'p', body: 'one' }, 'g1')
  const a = connect(core)
  a.read()
  const version = () => (db.prepare('select _mofu_version as v from posts').get() as { v: number }).v
  const was = version()
  core.insert('comments', { id: 'c', post: 'p', body: 'first' }, 'g2')
  core.insert('marks', { comment: 'c', who: 'bob', mark: '+1' }, 'g3')
  core.update('comments', ['c'], { body: 'first, and longer' })
  core.delete('marks', ['c', 'bob'])
  assert.equal(version(), was)
  assert.ok(following(db, 'p') > 0)
  const sent = a.read().flatMap((m) => (m.type === 'changes' ? m.changes : []))
  assert.deepEqual(sent.map((c) => [c.table, c.kind]), [['comments', 'insert'], ['marks', 'insert'], ['comments', 'update'], ['marks', 'delete']])
})

test('no more follows a row than may: the write that would is rejected and changes nothing, and the row itself is written as before', () => {
  const { db, core } = make({ followingMax: 1000 })
  core.insert('posts', { id: 'p', body: 'one' }, 'g0')
  core.insert('posts', { id: 'q', body: 'another' }, 'g00')
  const a = connect(core)
  a.read()
  const comment = (seq: number, id: string, body: string): Operation => ({ seq, table: 'comments', key: [id], gen: `c${seq}`, kind: 'insert', values: { id, post: 'p', body }, seen: 0, parent: 'g0' })
  let batch = 0
  const push = (...ops: Operation[]) => {
    core.push(a.line, { type: 'push', batch: ++batch, ops })
    return a.read().flatMap((m) => (m.type === 'changes' ? (m.results ?? []) : []))
  }
  const results = push(...Array.from({ length: 8 }, (_, i) => comment(i + 1, `c${i}`, 'x'.repeat(40))))
  const applied = results.filter(([, r]) => r === 'applied').length
  assert.ok(applied >= 3 && applied < 8, `${applied} of 8`)
  assert.deepEqual(results[applied], [applied + 1, 'rejected', 'more would follow a row than is sent with it'])
  assert.equal((db.prepare('select count(*) as n from comments').get() as { n: number }).n, applied)
  agrees(db)
  const full = following(db, 'p')
  assert.ok(full <= 1000 && pageOf(core, 'p').following === full)
  // One that follows a row that follows it is counted with the first.
  assert.deepEqual(push({ seq: 20, table: 'marks', key: ['c0', 'bob'], gen: 'm1', kind: 'insert', values: { comment: 'c0', who: 'bob', mark: 'y'.repeat(200) }, seen: 0, parent: 'c1' }).map(([, r]) => r), ['rejected'])
  // A row that would grow is refused, and one that does not is written.
  assert.deepEqual(push({ seq: 21, table: 'comments', key: ['c0'], gen: 'c1', kind: 'update', values: { body: { value: 'x'.repeat(400), base: 0 } } }).map(([, r]) => r), ['rejected'])
  assert.deepEqual(push({ seq: 22, table: 'comments', key: ['c0'], gen: 'c1', kind: 'update', values: { body: { value: 'short', base: 0 } } }).map(([, r]) => r), ['applied'])
  assert.ok(following(db, 'p') < full && pageOf(core, 'p').following === following(db, 'p'))
  // The row they follow is written however much follows it, and another row is as it was.
  assert.deepEqual(push({ seq: 23, table: 'posts', key: ['p'], gen: 'g0', kind: 'update', values: { body: { value: 'z'.repeat(5000), base: 0 } } }).map(([, r]) => r), ['applied'])
  assert.deepEqual(push({ seq: 24, table: 'comments', key: ['other'], gen: 'c24', kind: 'insert', values: { id: 'other', post: 'q', body: 'x'.repeat(40) }, seen: 0, parent: 'g00' }).map(([, r]) => r), ['applied'])
  // What is deleted makes room.
  assert.deepEqual(push({ seq: 25, table: 'comments', key: ['c1'], gen: 'c2', kind: 'delete' }, comment(26, 'again', 'x'.repeat(40))).map(([, r]) => r), ['applied', 'applied'])
  agrees(db)
  // The app's server is held to it as a device is.
  assert.throws(() => core.insert('comments', { id: 'big', post: 'p', body: 'x'.repeat(2000) }, 'gs'), /more would follow a row/)
  const page = pageOf(core, 'p')
  assert.ok(page.following <= 1000 && page.whole <= page.first! + 1000 + 200, JSON.stringify(page))
})

test('a row is counted as it was when it was last written: where the definition gives its table a column, what is kept still agrees, and goes as it came', () => {
  const { db, awake, core } = make()
  core.insert('posts', { id: 'p', body: 'one' }, 'g1')
  core.insert('comments', { id: 'c', post: 'p', body: 'first' }, 'g2')
  core.insert('comments', { id: 'd', post: 'p', body: 'second' }, 'g3')
  const before = following(db, 'p')
  const later = awake({ manifest: { actor: 'forum', tables: tables([text('lang')]) } })
  // They are sent with the column now, and were counted without it.
  assert.ok(pageOf(later, 'p').following > before)
  assert.equal(following(db, 'p'), before)
  agrees(db)
  // Written again, a row is counted as it is now.
  later.update('comments', ['c'], { body: 'first!' })
  agrees(db)
  later.delete('comments', ['c'])
  later.delete('comments', ['d'])
  assert.equal(following(db, 'p'), 0)
})

test('a table given a parent after it was synced, and one whose rows are then followed, count from there', () => {
  const db = new DatabaseSync(':memory:')
  db.exec('create table posts (id text primary key not null, body text not null); create table comments (id text primary key not null, post text not null, body text not null)')
  const [posts, comments] = tables()
  const start = (t: object[]) => {
    const core = new Core({ sql: nodeSql(db), manifest: { actor: 'forum', tables: t as never }, newActorId: () => 'actor', now: () => 0 })
    core.start()
    return core
  }
  start([posts!]).insert('posts', { id: 'p', body: 'one' }, 'g1')
  // A table synced before it had a parent has rows that were never counted.
  const { parent: _, ...alone } = comments!
  start([posts!, alone]).insert('comments', { id: 'old', post: 'p', body: 'before' }, 'g0')
  const core = start([posts!, comments!])
  assert.equal(following(db, 'p'), 0)
  core.insert('comments', { id: 'c', post: 'p', body: 'first' }, 'g2')
  const one = following(db, 'p')
  assert.ok(one > 0)
  // Written, it is counted from there; deleted, it takes away what it added and no more.
  core.update('comments', ['old'], { body: 'after' })
  assert.ok(following(db, 'p') > one)
  core.delete('comments', ['old'])
  assert.equal(following(db, 'p'), one)
  core.delete('comments', ['c'])
  assert.equal(following(db, 'p'), 0)
  core.insert('comments', { id: 'never', post: 'p', body: 'x' }, 'g3')
  db.exec("update comments set _mofu_bytes = null where id = 'never'; update posts set _mofu_following = null")
  core.delete('comments', ['never'])
  assert.equal(following(db, 'p'), 0)
})

test('a column restart that the row has no room for throws, and nothing of it is kept', () => {
  const { db, core } = make({ followingMax: 300 })
  core.insert('posts', { id: 'p', body: 'one' }, 'g1')
  core.insert('comments', { id: 'c', post: 'p', body: 'first' }, 'g2')
  const was = following(db, 'p')
  assert.throws(() => core.transaction(() => core.restartColumns('comments', ['c'], { body: 'x'.repeat(400) })), /was not restarted: more would follow a row/)
  assert.equal(following(db, 'p'), was)
  assert.equal((db.prepare('select body from comments').get() as { body: string }).body, 'first')
})
