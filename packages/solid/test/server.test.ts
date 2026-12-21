import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderToString } from '@solidjs/web'
import { world } from '../../client/test/shown.ts'
import { useActor, useLive, usePartition } from '../src/index.ts'

test('rendered on a server, a component shows what is so and begins no hold and listens to nothing', () => {
  const w = world()
  const Case = () => {
    const { connection } = useActor(w.actor)
    const messages = usePartition(w.actor.partition('messages', 'general'))
    const count = useLive(w.count)
    return `${connection()} ${messages.status()} ${count()}`
  }
  for (let i = 0; i < 3; i++) assert.match(renderToString(Case), /connecting loading 0/)
  assert.deepEqual(w.begun(), [0, 0, 0, 0, 0, 0, 0])
})

test('rendering an async iterable live value reads the current snapshot without opening the iterator', () => {
  const source = {
    current: 'Tea',
    subscribe(): never { throw new Error('No server subscriptions') },
    [Symbol.asyncIterator](): never { throw new Error('No server iterators') },
  }
  assert.match(renderToString(() => useLive(source)()), /Tea/)
})
