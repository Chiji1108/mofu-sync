import assert from 'node:assert/strict'
import { test } from 'node:test'
import { OrderedList } from '../src/index.ts'

test('concurrent moves keep one item, edits follow it and deleting it wins', () => {
  const list = new OrderedList().append('a').append('b').append('c')
  const id = list.items[1]!.id
  const a = list.move(id, 0)
  const b = list.move(id, 2).set(id, 'edited')
  assert.deepEqual(a.values, ['b', 'a', 'c'])
  assert.deepEqual(b.values, ['a', 'c', 'edited'])
  const result = a.merge(b)
  assert.deepEqual(result.items, b.merge(a).items)
  assert.equal(result.values.length, 3)
  assert.ok(result.items.some((item) => item.id === id && item.value === 'edited'))
  assert.deepEqual(result.merge(list.remove(id)).values, ['a', 'c'])
  assert.deepEqual(OrderedList.decode(OrderedList.encode(result)).items, result.items)
})
test('reorder against a mutable-array model', () => {
  let list = new OrderedList()
  const reference: string[] = []
  let seed = 42
  const random = (max: number) => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % max
  for (let n = 0; n < 200; n++) {
    const from = random(reference.length || 1)
    if (!reference.length || random(3) === 0) {
      reference.splice(from, 0, String(n))
      list = list.insert(from, String(n))
    } else {
      const to = random(reference.length)
      const [item] = reference.splice(from, 1)
      const id = list.items[from]!.id
      if (random(5) === 1) list = list.remove(id)
      else {
        reference.splice(to, 0, item!)
        list = list.move(id, to)
      }
    }
    assert.deepEqual(list.values, reference)
  }
})
