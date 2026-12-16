import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import fc from 'fast-check'
import { expectOf, type Vector } from '../../model/src/vectors.ts'
import type { Step } from '../../model/src/world.ts'
import { history, many, rules, steps } from '../../model/test/steps.ts'
import { BothWorld, has } from './beside.ts'

const folder = new URL('../../../vectors/', import.meta.url)
const vectors = readdirSync(folder).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(new URL(f, folder), 'utf8')) as Vector)
const ours = vectors.filter((v) => v.steps.every(has))

for (const partBytes of [1_000_000, 1]) {
  // A page is no larger than a message, so in messages of one change it ends elsewhere.
  for (const v of ours.filter((v) => partBytes > 1 || !v.steps.some((s) => s.do === 'want' || s.do === 'around'))) {
    test(`${v.name}${partBytes === 1 ? ', each change in a message of its own' : ''}`, () => {
      const w = new BothWorld(v.devices, partBytes)
      for (const s of v.steps) w.step(s)
      assert.deepEqual(JSON.parse(JSON.stringify(expectOf(w))), v.expect)
    })
  }
}

test('the vectors run are those of what the core has', () => {
  console.log(`${ours.length} of ${vectors.length} vectors`)
  assert.ok(ours.length >= 70)
})

const runs = Number(process.env.RUNS ?? 1500)
for (const tables of [['t'], ['m'], ['m', 'c']] as const) for (const partBytes of [1_000_000, 1]) {
  test(`random histories of ${tables}: the core and the model are the same at every step${partBytes === 1 ? ', in many messages' : ''}`, () => {
    const step = steps(3, [...tables], tables.length === 1 && tables[0] === 'm' ? many : undefined).map((s) => ('doc' in s ? { ...s, doc: [] } : s) as Step).filter(has)
    const plain = rules.filter((r) => r.a !== 'latestEdit' && r.b !== 'latestEdit')
    fc.assert(
      fc.property(plain, history(step), (start, list) => {
        const w = new BothWorld(3, partBytes)
        w.actor.rules = start
        for (const s of list) {
          w.step(s)
          assert.deepEqual(w.check(), [])
        }
        w.settle()
        assert.deepEqual(w.differences(), [])
      }),
      { numRuns: runs },
    )
  })
}
