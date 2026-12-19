import { useActor, useLive, usePartition } from '../src/index.ts'

export function Case(props: { actor: any; count: any }) {
  const { status, connection } = useActor(props.actor)
  const messages = usePartition(props.actor, 'messages' as never, 'general' as never)
  const count = useLive<number>(props.count)
  return (
    <p id="shown">
      {connection()} {status()} {messages.status()} {messages.ranges().length} {String(messages.hasOlder())} {count()}
    </p>
  )
}
