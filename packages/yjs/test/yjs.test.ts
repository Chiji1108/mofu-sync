import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as Y from 'yjs'
import { yjs } from '../src/index.ts'

const { merge, diff } = yjs()
const text = (state: Uint8Array) => {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, state)
  return doc.getText('notes').toString()
}
const written = (base: Uint8Array | null, line: string) => {
  const doc = new Y.Doc()
  if (base) Y.applyUpdate(doc, base)
  doc.getText('notes').insert(doc.getText('notes').length, line)
  return Y.encodeStateAsUpdate(doc)
}

test('two people write apart, and both lines are there whichever arrives first', () => {
  const start = written(null, 'Agenda\n')
  const alice = written(start, 'from Alice\n')
  const bob = written(start, 'from Bob\n')
  const one = text(merge(merge(start, alice), bob))
  assert.equal(one, text(merge(merge(start, bob), alice)))
  assert.ok(one.startsWith('Agenda\n') && one.includes('from Alice\n') && one.includes('from Bob\n'))
})

test('the same thing arriving twice changes nothing', () => {
  const start = written(null, 'Agenda\n')
  const alice = written(start, 'from Alice\n')
  assert.equal(text(merge(merge(start, alice), alice)), 'Agenda\nfrom Alice\n')
})

test('what is sent is what was added, and merging it into the confirmed state gives the whole', () => {
  const confirmed = written(null, 'Agenda\n'.repeat(200))
  const current = written(confirmed, 'one more line\n')
  const sent = diff!(current, confirmed)
  assert.ok(sent.length < current.length / 10)
  assert.equal(text(merge(confirmed, sent)), text(current))
})
