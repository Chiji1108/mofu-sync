import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { compile } from 'svelte/compiler'
import { render } from 'svelte/server'
import { world } from '../../client/test/shown.ts'

test('rendered on a server, a component shows what is so and begins no hold and listens to nothing', async () => {
  // Compiled for a server and put beside its source, so that what it imports is found.
  const made = `${import.meta.dirname}/Case.server.js`
  writeFileSync(made, compile(readFileSync(`${import.meta.dirname}/Case.svelte`, 'utf8'), { generate: 'server', filename: 'Case.svelte' }).js.code)
  try {
    const { default: Case } = await import(made)
    const w = world()
    for (let i = 0; i < 3; i++) assert.match(render(Case, { props: { actor: w.actor, count: w.count } }).body, /connecting loading loading 0 false 0/)
    assert.deepEqual(w.begun(), [0, 0, 0, 0, 0, 0, 0])
  } finally {
    rmSync(made)
  }
})
