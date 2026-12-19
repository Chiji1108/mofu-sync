import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSSRApp, defineComponent, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { world } from '../../client/test/shown.ts'
import { useActor, useLive, usePartition } from '../src/index.ts'

test('rendered on a server, a component shows what is so and begins no hold and listens to nothing', async () => {
  const w = world()
  const Case = defineComponent({
    setup() {
      const { connection } = useActor(w.actor as never)
      const messages = usePartition(w.actor as never, 'messages' as never, 'general' as never)
      const count = useLive(w.count)
      return () => h('p', `${connection.value} ${messages.status.value} ${count.value}`)
    },
  })
  for (let i = 0; i < 3; i++) assert.equal(await renderToString(createSSRApp(Case)), '<p>connecting loading 0</p>')
  assert.deepEqual(w.begun(), [0, 0, 0, 0, 0, 0, 0])
})
