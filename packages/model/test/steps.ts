import fc from 'fast-check'
import type { Step } from '../src/world.ts'

// The steps fast-check chooses from, and the histories it makes of them.

const val = fc.integer({ min: 0, max: 3 })
const amount = fc.integer({ min: 1, max: 3 })
// `b` may be null, and `a` may not.
const maybe = fc.option(val, { nil: null, freq: 4 })
const write = fc.oneof(fc.record({ col: fc.constant('a' as const), value: val }), fc.record({ col: fc.constant('b' as const), value: maybe }))
const anyValue = ['overwrite', 'reject', 'latestEdit', 'first'] as const
export const rules = fc.record({ a: fc.constantFrom(...anyValue, 'max' as const, 'min' as const), b: fc.constantFrom(...anyValue) })
// A partition of a document: a few of six things it may hold.
const docPart = fc.subarray([1, 2, 3, 4, 5, 6], { maxLength: 2 })
const partition = fc.constantFrom('x', 'y')
// A third identity has no device of its own: someone who signs in later.
const identity = fc.constantFrom(1, 2, 3)
// The app's check refuses about one change in ten.
const bad = fc.integer({ min: 0, max: 9 }).map((i) => i === 0)
const exclude = fc.subarray([1, 2]).filter((k) => k.length < 2)
// What the check says of who is sent a row: most often everyone. Some of these leave the writer out, which is refused.
const who = fc.oneof(
  { weight: 6, arbitrary: fc.constant({ exclude: [] as number[] }) },
  { weight: 2, arbitrary: fc.constantFrom({ exclude: [1] }, { exclude: [2] }) },
  { weight: 3, arbitrary: fc.constantFrom({ exclude: [], include: [1] }, { exclude: [], include: [2] }, { exclude: [], include: [1, 2] }) },
)
const sentTo = <T,>(arb: fc.Arbitrary<T>) => fc.tuple(arb, who).map(([x, v]) => ({ ...x, ...v }))

/** A page is two rows, so a partition of more than one page takes more than two keys. */
export const many = ['k', 'j', 'l', 'o', 'p', 'q']
export const steps = (devices: number, tables: ('t' | 'm' | 'c')[], keys = ['k', 'j']) => {
  const key = fc.constantFrom(...keys)
  const row = { a: val, b: maybe, n: val, doc: docPart, partition, parentKey: key }
  const d = fc.integer({ min: 0, max: devices - 1 })
  const table = fc.constantFrom(...tables)
  const one = <T extends Step['do']>(name: T, rest: object = {}) => fc.record({ do: fc.constant(name), ...rest })
  /** What an app writes. */
  const writes = [
    { weight: 6, arbitrary: sentTo(one('insert', { d, table, key, bad, ...row })) },
    { weight: 5, arbitrary: fc.tuple(one('set', { d, table, key, bad }), write).map(([s, w]) => ({ ...s, ...w })) },
    { weight: 3, arbitrary: one('add', { d, table, key, amount, bad }) },
    { weight: 4, arbitrary: one('merge', { d, table, key, payload: docPart.filter((p) => p.length > 0), bad }) },
    { weight: 3, arbitrary: one('elements', { d, table, key, value: fc.subarray([1, 2, 3, 4]), bad }) },
    { weight: 3, arbitrary: one('entries', { d, table, key, value: fc.dictionary(fc.constantFrom('x', 'y', 'z'), fc.integer({ min: 1, max: 3 })), bad }) },
    { weight: 4, arbitrary: one('delete', { d, table, key, bad }) },
  ]
  return fc.oneof(
    ...writes,
    // Some of them in one transaction, to be applied all or none. No document is written in one.
    { weight: 3, arbitrary: one('atomic', { d, writes: fc.array(fc.oneof(...writes).filter((w) => w.do !== 'merge').map((w) => (w.do === 'insert' ? { ...w, doc: [] } : w)), { minLength: 1, maxLength: 3 }) }) },
    { weight: 3, arbitrary: one('connect', { d }) },
    { weight: 1, arbitrary: one('disconnect', { d }) },
    { weight: 1, arbitrary: one('reopen', { d }) },
    { weight: 3, arbitrary: one('actorReadsEarlier', { d }) },
    { weight: 5, arbitrary: one('push', { d }) },
    { weight: 10, arbitrary: one('actorReads', { d }) },
    { weight: 10, arbitrary: one('deviceReads', { d }) },
    { weight: 3, arbitrary: one('want', { d, partition }) },
    { weight: 1, arbitrary: one('unwant', { d, partition }) },
    { weight: 1, arbitrary: one('letGo', { d, partition }) },
    { weight: 2, arbitrary: one('older', { d, partition }) },
    { weight: 1, arbitrary: one('around', { d, partition, at: fc.nat(20) }) },
    { weight: 1, arbitrary: one('fetch', { d, key }) },
    { weight: 1, arbitrary: one('identity', { d, identity }) },
    { weight: 4, arbitrary: one('present', { d, speaker: fc.constantFrom(0, 1), value: fc.option(val, { nil: null, freq: 4 }), exclude, bad }) },
    { weight: 2, arbitrary: one('shout', { d, exclude, bad }) },
    { weight: 1, arbitrary: one('serverShout') },
    { weight: 2, arbitrary: sentTo(one('serverInsert', { table, key, ...row })) },
    { weight: 1, arbitrary: fc.tuple(one('serverSet', { table, key }), write).map(([s, w]) => ({ ...s, ...w })) },
    { weight: 1, arbitrary: one('serverAdd', { table, key, amount }) },
    { weight: 1, arbitrary: one('serverMerge', { table, key, payload: docPart.filter((p) => p.length > 0) }) },
    { weight: 2, arbitrary: one('serverRestart', { table, key, col: fc.constantFrom('a' as const, 'b' as const, 'n' as const, 's' as const, 'm' as const, 'doc' as const), value: val }) },
    { weight: 1, arbitrary: one('serverDelete', { table, key }) },
    { weight: 1, arbitrary: one('rules', { rules }) },
    { weight: 5, arbitrary: one('pass', { time: fc.integer({ min: 1, max: 3 }) }) },
    { weight: 1, arbitrary: one('clock', { d, ahead: fc.integer({ min: -6, max: 6 }) }) },
    { weight: 1, arbitrary: one('forget') },
    { weight: 1, arbitrary: one('actorBackup') },
    { weight: 1, arbitrary: one('actorRestore') },
    { weight: 2, arbitrary: one('actorStarts') },
    { weight: 1, arbitrary: one('deviceBackup', { d }) },
    { weight: 1, arbitrary: one('deviceRestore', { d }) },
    { weight: 1, arbitrary: one('startAsNewClient', { d }) },
    { weight: 1, arbitrary: one('deploy', { breaking: fc.boolean() }) },
    { weight: 1, arbitrary: one('rollback') },
    { weight: 1, arbitrary: one('update', { d }) },
    { weight: 1, arbitrary: one('replay', { d }) },
    { weight: 2, arbitrary: one('deliverDownstream', { outcome: fc.constantFrom('stored', 'stored', 'lost', 'unknown'), most: fc.integer({ min: 1, max: 5 }) }) },
    { weight: 4, arbitrary: one('read', { i: fc.nat(20), again: fc.boolean() }) },
    { weight: 1, arbitrary: one('tellAgain', { forgotten: fc.boolean() }) },
  ) as fc.Arbitrary<Step>
}

export const runs = Number(process.env.RUNS ?? 20000)
export const history = (step: fc.Arbitrary<Step>) => fc.array(step, { maxLength: 120, size: 'max' })
