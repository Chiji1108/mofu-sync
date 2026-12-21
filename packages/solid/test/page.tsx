import { render } from '@solidjs/web'
import { createSignal } from 'solid-js'
import { shows } from '../../client/test/shown.ts'
import { Case } from './Case.tsx'

void shows((target, initial) => {
  const [current, switchTo] = createSignal(initial)
  const unmount = render(() => <Case actor={current().actor} count={current().count} />, target)
  return { switchTo, unmount }
})
