import { render } from '@solidjs/web'
import { createSignal } from 'solid-js'
import { shows } from '../../client/test/shown.ts'
import { Case } from './Case.tsx'

void shows((target, initial) => {
  const [current, switchTo] = createSignal(initial)
  // ORM watches are also async iterables. Using the component binding
  // must not let a Solid memo start a competing async loop.
  const count = () => Object.assign(current().count, {
    [Symbol.asyncIterator](): never { throw new Error('Unexpected iterator') },
  })
  const unmount = render(() => <Case actor={current().actor} count={count()} />, target)
  return { switchTo, unmount }
})
