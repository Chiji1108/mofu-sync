import type { Live, Partition } from '@mofu-sync/client'
import { actions, actorOf, list, observe, read, type ActorSource, type Optional, type Request, type Source } from '@mofu-sync/orm/live'
import { createSubscriber } from 'svelte/reactivity'

/** Rebuild the subscription when inputs change, independently of updates
 * from SQLite. No listener is installed until a reactive consumer reads it. */
export function useLive<T>(source: Source<Live<T>>) {
  const value = $derived.by(() => {
    const live = read(source)
    const track = createSubscriber(update => live.subscribe(update))
    return () => {
      track()
      return live.current
    }
  })
  return { get current() { return value() } }
}

export function useRequest<T>(source: Source<Optional<Request<T>>>) {
  return useLive(() => observe(typeof source === 'function' ? source() : source))
}

export function useQuery<T>(source: Source<Optional<Request<T[]>>>) {
  const snapshot = useRequest(source)
  const result = $derived(list(snapshot.current))
  return {
    get data() { return result.data },
    get status() { return result.status },
  }
}

export function useActor(source: Source<ActorSource>) {
  const actor = $derived(actorOf(read(source)))
  $effect(() => actor.hold())
  const status = useLive(() => actor.status)
  const connection = useLive(() => actor.connection)
  return {
    get status() { return status.current },
    get connection() { return connection.current },
  }
}

export function usePartition(source: Source<Partition>) {
  const partition = $derived(read(source))
  $effect(() => partition.hold())
  const status = useLive(() => partition.status)
  const ranges = useLive(() => partition.ranges)
  return {
    get status() { return status.current },
    get ranges() { return ranges.current },
    get hasOlder() { return ranges.current.at(-1)?.hasOlder ?? false },
    ...actions(() => partition),
    get partition() { return partition },
  }
}
