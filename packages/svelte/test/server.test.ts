import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { world } from '../../client/test/shown.ts'

test('server-rendered components acquire neither subscriptions nor holds', async (t) => {
  const server = await createServer({
    configFile: false,
    plugins: [svelte({ configFile: false })],
    server: { middlewareMode: true, hmr: false },
  })
  t.after(() => server.close())
  const { page } = await server.ssrLoadModule('/test/render.ts')
  const w = world()
  for (let i = 0; i < 3; i++) {
    assert.match(page(w), /connecting loading loading 0 false 0/)
  }
  assert.deepEqual(w.begun(), [0, 0, 0, 0, 0, 0, 0])
})
