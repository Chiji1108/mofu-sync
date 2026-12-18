import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Core, type Options, type Rec } from '../src/index.ts'
import { nodeSql } from './node.ts'

// What is told downstream that the model has no word for: columns left out, how large a record and a call may be, other tables told
// than before, and an actor that wakes. That the telling is the model's is checked beside it, in vectors.test.ts.

const text = (name: string) => ({ name, type: 'text' as const, nullable: false, representation: 'value' as const })
const manifest = {
  actor: 'workspace',
  tables: [
    { name: 'lists', key: ['id'], paged: false, columns: [text('id'), text('title')] },
    { name: 'tasks', key: ['id'], paged: false, columns: [text('id'), text('list'), text('title'), text('notes')], parent: { table: 'lists', by: ['list'] } },
    { name: 'steps', key: ['id'], paged: false, columns: [text('id'), text('task'), text('title')], parent: { table: 'tasks', by: ['task'] } },
    { name: 'drafts', key: ['id'], paged: false, columns: [text('id'), text('title')] },
  ],
}
const all = { lists: true, tasks: true, steps: true } as const
const make = (downstream: Options['downstream'] = { actor: 'w', tables: all }) => {
  const db = new DatabaseSync(':memory:')
  db.exec(`create table lists (id text primary key not null, title text not null); create table tasks (id text primary key not null, list text not null, title text not null, notes text not null default '');
    create table steps (id text primary key not null, task text not null, title text not null); create table drafts (id text primary key not null, title text not null)`)
  let now = 0
  const awake = (downstream: Options['downstream']) => {
    const core = new Core({ sql: nodeSql(db), manifest, newActorId: () => 'actor', now: () => now, downstream })
    core.start()
    return core
  }
  return { db, awake, core: awake(downstream), at: (t: number) => (now = t) }
}
/** Tells until there is no more, each call stored. */
const tell = (core: Core, most?: number) => {
  const out: Rec[][] = []
  while (core.untold) {
    const { records, told } = core.tellNext(most)!
    out.push(records)
    core.tellStored(told)
  }
  return out
}
const said = (records: Rec[]) => records.map((r) => (r.kind === 'all' ? `all ${r.pass}@${r.version}` : `${r.kind} ${r.table}/${r.key} ${r.pass}@${r.version}`))

test('a row is told as it is, with whom it is for and the keys of the rows it follows; a column left out and a table not named are not told', () => {
  const { core } = make({ actor: 'w', tables: { ...all, tasks: { without: ['notes'] } } })
  core.insert('lists', { id: 'l', title: 'Home' }, 'g1', { exclude: ['mallory'] })
  core.insert('tasks', { id: 't', list: 'l', title: 'Paint', notes: 'secret' }, 'g2')
  core.insert('steps', { id: 's', task: 't', title: 'Buy paint' }, 'g3')
  core.insert('drafts', { id: 'd', title: 'x' }, 'g4')
  assert.ok(core.untold)
  const [records, ...more] = tell(core)
  assert.equal(more.length, 0)
  assert.deepEqual(records, [
    { format: 1, actor: 'w', pass: 1, version: 1, kind: 'row', table: 'lists', key: ['l'], values: { id: 'l', title: 'Home' }, visibility: { exclude: ['mallory'] }, follows: [] },
    { format: 1, actor: 'w', pass: 1, version: 2, kind: 'row', table: 'tasks', key: ['t'], values: { id: 't', list: 'l', title: 'Paint' }, visibility: { exclude: ['mallory'] }, follows: [['l']] },
    { format: 1, actor: 'w', pass: 1, version: 3, kind: 'row', table: 'steps', key: ['s'], values: { id: 's', task: 't', title: 'Buy paint' }, visibility: { exclude: ['mallory'] }, follows: [['t'], ['l']] },
    { format: 1, actor: 'w', pass: 1, version: 0, kind: 'all' },
  ])
  assert.ok(!core.untold)
  assert.equal(core.tellNext()!.records.length, 0)
})

test('a row changed many times is told once, a deleted one by its own delete alone, and a call that was not stored is made again as the rows are by then', () => {
  const { core } = make()
  core.insert('lists', { id: 'l', title: 'a' }, 'g1')
  tell(core)
  for (const title of ['b', 'c', 'd']) core.update('lists', ['l'], { title })
  core.insert('tasks', { id: 't', list: 'l', title: 'x' }, 'g2')
  const lost = core.tellNext()!
  assert.deepEqual(said(lost.records), ['row lists/l 1@4', 'row tasks/t 1@5'])
  // Nothing says it was stored. The list is deleted meanwhile, and the task with it.
  core.delete('lists', ['l'])
  assert.deepEqual(tell(core).map(said), [['gone lists/l 1@6']])
})

test('a call holds so many bytes and no more, and a row that does not fit a record is told as too large', () => {
  const { core } = make({ actor: 'w', tables: all, recordBytes: 400, callBytes: 700 })
  for (const [i, n] of [50, 50, 1000, 50, 50, 50].entries()) core.insert('lists', { id: `l${i}`, title: 'x'.repeat(n) }, `g${i}`)
  const calls = tell(core)
  assert.deepEqual(calls.map(said), [
    ['row lists/l0 1@1', 'row lists/l1 1@2', 'large lists/l2 1@3', 'row lists/l3 1@4', 'all 1@0'],
    ['row lists/l4 1@5', 'row lists/l5 1@6'],
  ])
  // The word that a pass is whole is one small record more.
  for (const records of calls) assert.ok(records.filter((r) => r.kind !== 'all').reduce((n, r) => n + JSON.stringify(r).length, 0) <= 700)
})

test('what is counted is what is sent: the bytes of a record with the name of its actor in it', () => {
  // A name of 300 bytes, in letters of three bytes each. Without it each of these rows is far under the most a record may be.
  const actor = 'あ'.repeat(100)
  const { core } = make({ actor, tables: all, recordBytes: 480, callBytes: 1000 })
  core.insert('lists', { id: 'a', title: 'x'.repeat(10) }, 'g1')
  core.insert('lists', { id: 'b', title: 'x'.repeat(10) }, 'g2')
  core.insert('lists', { id: 'c', title: 'x'.repeat(60) }, 'g3')
  const calls: { records: Rec[]; contents: Uint8Array[] }[] = []
  while (core.untold) {
    const next = core.tellNext()!
    calls.push(next)
    core.tellStored(next.told)
  }
  assert.deepEqual(calls.map((c) => said(c.records)), [['row lists/a 1@1', 'row lists/b 1@2', 'all 1@0'], ['large lists/c 1@3']])
  for (const { records, contents } of calls) {
    assert.deepEqual(contents.map((c) => JSON.parse(new TextDecoder().decode(c))), records)
    assert.ok(records.every((r) => r.actor === actor))
    assert.ok(contents.filter((_, i) => records[i]!.kind !== 'all').reduce((n, c) => n + c.length, 0) <= 1000)
    assert.ok(contents.every((c) => c.length <= 480 || JSON.parse(new TextDecoder().decode(c)).kind !== 'row'))
  }
})

test('everything is told again where it is asked for, where other tables or columns are told than before, and where a delete was forgotten before it was told', () => {
  const { core, awake, at } = make()
  core.insert('lists', { id: 'l', title: 'a' }, 'g1')
  core.insert('lists', { id: 'k', title: 'b' }, 'g2')
  assert.deepEqual(tell(core).map(said), [['row lists/l 1@1', 'row lists/k 1@2', 'all 1@0']])

  // Asked for while a call is on its way: what that call says it told is of the pass before, and is not kept.
  const { told } = core.tellNext(1)!
  core.republish()
  core.tellStored(told)
  assert.deepEqual(tell(core, 1).map(said), [['row lists/l 2@1'], ['row lists/k 2@2', 'all 2@2']])

  // Waking with the same choice tells nothing. With another, everything.
  assert.ok(!awake({ actor: 'w', tables: all }).untold)
  const other = awake({ actor: 'w', tables: { lists: { without: ['title'] } } })
  assert.deepEqual(tell(other).map(said), [['row lists/l 3@1', 'row lists/k 3@2', 'all 3@2']])
  assert.ok(!awake({ actor: 'w', tables: { lists: { without: ['title'] } } }).untold)

  // A delete that the stream could not be told of for longer than deletes are remembered.
  at(1)
  other.delete('lists', ['l'])
  other.expire(2)
  assert.deepEqual(tell(other).map(said), [['row lists/k 4@2', 'all 4@3']])
})

test('an actor that ends tells of a pass with nothing in it, and one that tells nothing downstream has nothing to say', () => {
  const { core } = make()
  core.insert('lists', { id: 'l', title: 'a' }, 'g1')
  assert.deepEqual(core.ending, { format: 1, actor: 'w', pass: 2, version: 1, kind: 'all' })
  const none = make(null as never).awake(undefined)
  assert.deepEqual([none.untold, none.tellNext(), none.ending], [false, undefined, undefined])
  assert.throws(() => make({ actor: 'w', tables: { nothing: true } }), /no synced table is named "nothing"/)
})
