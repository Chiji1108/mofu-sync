import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { world } from '../../client/test/shown.ts'
import { useActor, useLive, usePartition } from '../src/index.ts'

test('rendered on a server, a component shows what is so and begins no hold and listens to nothing', () => {
  const w = world()
  const Case = () => {
    const { connection } = useActor(w.actor as never)
    const messages = usePartition(w.actor as never, 'messages' as never, 'general' as never)
    const count = useLive(w.count)
    return createElement('p', null, `${connection} ${messages.status} ${count}`)
  }
  for (let i = 0; i < 3; i++) assert.equal(renderToString(createElement(Case)), '<p>connecting loading 0</p>')
  assert.deepEqual(w.begun(), [0, 0, 0, 0, 0, 0, 0])
})
