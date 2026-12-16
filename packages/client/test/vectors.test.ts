import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import fc from 'fast-check'
import type { Vector } from '../../model/src/vectors.ts'
import type { Step } from '../../model/src/world.ts'
import { many, rules, steps } from '../../model/test/steps.ts'
import { ClientWorld, has } from './beside.ts'

const folder = new URL('../../../vectors/', import.meta.url)
const vectors = readdirSync(folder).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(new URL(f, folder), 'utf8')) as Vector)
const ours = vectors.filter((v) => v.steps.every(has))

for (const v of ours) {
  test(v.name, async () => {
    const w = new ClientWorld(v.devices)
    for (const s of v.steps) await w.step(s)
  })
}
test('the vectors run are those of what the client has', () => assert.ok(ours.length >= 70, `${ours.length}`))

const runs = Number(process.env.RUNS ?? 500)
/** A device connects, hears, sends and is answered. Single steps drawn alone seldom come to it. */
const round = (d: number): Step[] => [
  ...(['connect', 'actorReads', 'deviceReads', 'deviceReads', 'push', 'actorReads', 'deviceReads', 'deviceReads'] as const).map((what) => ({ do: what, d }) as Step),
]
for (const tables of [['t'], ['m'], ['m', 'c']] as const) test(`random histories of ${tables}: the client and the model are the same at every step`, async () => {
  const devices = 2
  const step = steps(devices, [...tables], tables.length === 1 && tables[0] === 'm' ? many : undefined).map((s) => ('doc' in s ? { ...s, doc: [] } : s) as Step).filter(has)
  // Cut short anywhere, so that a connection may be lost at any point of it.
  const rounds = fc.tuple(fc.integer({ min: 0, max: devices - 1 }), fc.integer({ min: 2, max: 8 })).map(([d, n]) => round(d).slice(0, n))
  const lists = fc.array(fc.oneof({ weight: 8, arbitrary: step.map((s) => [s]) }, { weight: 2, arbitrary: rounds }), { maxLength: 80, size: 'max' }).map((l) => l.flat())
  let pushed = 0
  let pages = 0
  await fc.assert(
    fc.asyncProperty(rules, lists, async (start, list) => {
      const w = new ClientWorld(devices)
      w.world.actor.rules = start
      for (const s of [...list, ...[0, 1, 0, 1].flatMap(round)]) await w.step(s)
      pushed += w.pushed
      pages += w.pages
    }),
    { numRuns: runs },
  )
  console.log(`${pushed} pushes, ${pages} pages`)
  assert.ok(pushed > runs / 2)
  assert.ok(tables[0] === 't' || pages > runs / 3)
})
