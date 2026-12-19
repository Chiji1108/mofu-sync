import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { shows } from '../../client/test/shown.ts'
import { useActor, useLive, usePartition } from '../src/index.ts'

function Case({ actor, count }: { actor: any; count: any }) {
  const { status, connection } = useActor(actor)
  const messages = usePartition(actor, 'messages' as never, 'general' as never)
  const n = useLive<number>(count)
  return createElement('p', { id: 'shown' }, `${connection} ${status} ${messages.status} ${messages.ranges.length} ${messages.hasOlder} ${n}`)
}

void shows((target, { actor, count }) => {
  const root = createRoot(target)
  root.render(createElement(Case, { actor, count }))
  return () => root.unmount()
})
