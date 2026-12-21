import { createElement, Fragment } from 'react'
import { createRoot } from 'react-dom/client'
import { inlineQueries } from './queries.ts'
import { shows } from '../../client/test/shown.ts'
import { useActor, useLive, usePartition } from '../src/index.ts'

function Case({ actor, count }: Pick<import('../../client/test/shown.ts').World, 'actor' | 'count'>) {
  const { status, connection } = useActor(actor)
  const messages = usePartition(actor.partition('messages', 'general'))
  const n = useLive<number>(count)
  return createElement(Fragment, null,
    createElement('p', { id: 'shown' }, `${connection} ${status} ${messages.status} ${messages.ranges.length} ${messages.hasOlder} ${n}`),
    createElement('button', { onClick: () => messages.loadNewest() }, 'Load'),
  )
}

inlineQueries().then(() => shows((target, initial) => {
  const root = createRoot(target)
  const switchTo = ({ actor, count }: import('../../client/test/shown.ts').World) => root.render(createElement(Case, { actor, count }))
  switchTo(initial)
  return { switchTo, unmount: () => root.unmount() }
})).catch(error => {
  document.querySelector('#out')!.textContent = String(error) + ' failed'
})
