import { useActor, useLive, usePartition } from '../src/index.ts'

export function Case(props: Pick<import('../../client/test/shown.ts').World, 'actor' | 'count'>) {
  const { status, connection } = useActor(() => props.actor)
  const messages = usePartition(() => props.actor.partition('messages', 'general'))
  const count = useLive(() => props.count)
  return (
    <>
    <p id="shown">
      {connection()} {status()} {messages.status()} {messages.ranges().length} {String(messages.hasOlder())} {count()}
    </p>
    <button onClick={() => messages.loadNewest()}>Load</button>
    </>
  )
}
