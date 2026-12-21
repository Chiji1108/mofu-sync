import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Escrow, InsufficientRights } from '../src/index.ts'

const ledger = Escrow.create(8).grant('a', 5, 'a').grant('b', 3, 'b')
const merge = (a: Escrow, b: Escrow) =>
  Escrow.decode(JSON.stringify({ ...JSON.parse(Escrow.encode(a)), ...JSON.parse(Escrow.encode(b)) }))
const check = (from: Escrow, to: Escrow, installation?: string) =>
  Escrow.validate({
    change: 'update',
    identity: 'user',
    installation,
    table: 'stock',
    column: 'available',
    before: Escrow.encode(from),
    after: Escrow.encode(to),
  })

test('disjoint grants bound offline sales, returns can be allocated again', () => {
  const a = ledger.spend('a', 4, 'sale1').release('a', 1, 'unused')
  const b = ledger.spend('b', 3, 'sale2')
  assert.throws(() => b.spend('b', 1, 'sale3'), InsufficientRights)
  check(ledger, a, 'a')
  check(a, merge(a, b), 'b')
  const after = merge(a, b)
  assert.equal(after.remaining, 1)
  assert.equal(after.unallocated, 1)
  assert.throws(() => after.grant('b', 2, 'b2'))
  const last = after.grant('b', 1, 'b2').spend('b', 1, 'last')
  assert.equal(last.remaining, 0)
  assert.equal(last.replenish(8, 'restock').remaining, 8)
  assert.throws(() => last.replenish(9, 'restock'))
})
test('lost responses, reverted backups and forged authority', () => {
  const first = ledger.spend('a', 3, 'sale')
  assert.equal(first.spend('a', 3, 'sale'), first)
  assert.equal(merge(first, first).remaining, 5)
  assert.throws(() => first.spend('a', 1, 'sale'))
  assert.throws(() => merge(first, ledger.spend('a', 1, 'restore')))
  assert.throws(() => check(ledger, first, 'b'))
  assert.throws(() => check(ledger, first))
  assert.throws(() => check(first, first.replenish(3, 'bad'), 'a'))
  assert.throws(() => check(first, ledger, 'a'))
  assert.equal(first.available('newDevice'), 0)
})
