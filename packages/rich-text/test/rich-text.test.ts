import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RichText } from '../src/index.ts'

test('overlapping marks keep their own ranges and concurrent insertions survive deletes', () => {
  const start = new RichText().insert(0, 'A𠮷😀Z')
  const a = start.format(1, 2, 'bold', 'yes')
  const b = start.format(2, 2, 'link', '/url')
  assert.equal(start.length, 4)
  assert.deepEqual(a.merge(b).runs, [
    { text: 'A', marks: {} },
    { text: '𠮷', marks: { bold: 'yes' } },
    { text: '😀', marks: { bold: 'yes', link: '/url' } },
    { text: 'Z', marks: { link: '/url' } },
  ])
  const c = a.insert(2, '🐈')
  const d = b.delete(0, 4)
  assert.deepEqual(c.merge(d).runs, [{ text: '🐈', marks: { bold: 'yes' } }])
  assert.deepEqual(c.merge(d).runs, d.merge(c).merge(d).runs)
  assert.deepEqual(a.format(1, 2, 'bold', null).runs, [{ text: start.text, marks: {} }])
})
test('two writers inserting words at the same gap keep whole runs, independent of order', () => {
  const start = new RichText().insert(0, '[]')
  const a = start.insert(1, 'hello')
  const b = start.insert(1, 'world')
  const c = start.insert(1, '🌎')
  assert.match(a.merge(b).text, /^\[(helloworld|worldhello)\]$/)
  const result = b.merge(c).merge(a)
  assert.deepEqual(result.runs, a.merge(c.merge(b)).runs)
  assert.deepEqual(RichText.decode(RichText.encode(result)).runs, result.runs)
  assert.throws(() => result.format(0, 999, 'bold', 'yes'))
})
