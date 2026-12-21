import type { Live, Partition } from '@mofu-sync/client'
import { actions, actorOf, list, observe, read, type ActorSource, type Optional, type Request, type Source } from '@mofu-sync/orm/live'
import { createEffect, createMemo, createSignal, type Accessor } from 'solid-js'

/** Read the new source immediately. Only the effect acquires a subscription. */
export function useLive<T>(source: Source<Live<T>>): Accessor<T> {
  // Solid 2 consumes async iterables returned directly from a memo.
  // Keep the live handle intact so only the effect owns a subscription.
  const current = createMemo<{ live: Live<T> }>(previous => {
    const live = read(source)
    return previous?.live === live ? previous : { live }
  })
  const [revision, bump] = createSignal(0)
  const update = () => bump(n => n + 1)
  createEffect(current, ({ live }) => {
    const stop = live.subscribe(update)
    update()
    return stop
  })
  return () => {
    revision()
    return current().live.current
  }
}

export function useRequest<T>(source: Source<Optional<Request<T>>>) {
  return useLive(() => observe(typeof source === 'function' ? source() : source))
}

export function useQuery<T>(source: Source<Optional<Request<T[]>>>) {
  const snapshot = useRequest(source)
  const result = createMemo(() => list(snapshot()))
  return { data: () => result().data, status: () => result().status }
}

export function useActor(source: Source<ActorSource>) {
  const actor = createMemo(() => actorOf(read(source)))
  createEffect(actor, value => value.hold())
  return { status: useLive(() => actor().status), connection: useLive(() => actor().connection) }
}

export function usePartition(source: Source<Partition>) {
  const partition = createMemo(() => read(source))
  createEffect(partition, value => value.hold())
  const ranges = useLive(() => partition().ranges)
  return {
    status: useLive(() => partition().status),
    ranges,
    hasOlder: () => ranges().at(-1)?.hasOlder ?? false,
    ...actions(partition),
    partition,
  }
}
