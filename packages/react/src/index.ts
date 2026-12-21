'use client'
import type { Live, Partition } from '@mofu-sync/client'
import { actorOf, list, observe, type ActorSource, type ListQuery, type Optional, type Request } from '@mofu-sync/orm/live'
import { useEffect, useMemo, useSyncExternalStore } from 'react'

/** Read the same snapshot on the server and during hydration. */
export function useLive<T>(live: Live<T>): T {
  const now = () => live.current
  return useSyncExternalStore(live.subscribe, now, now)
}

/** Pass an actor or a connected scope, e.g. useActor(db.notebook(id)). */
export function useActor(source: ActorSource) {
  const actor = actorOf(source)
  useEffect(() => actor.hold(), [actor])
  return { status: useLive(actor.status), connection: useLive(actor.connection) }
}

export function usePartition(partition: Partition) {
  useEffect(() => partition.hold(), [partition])
  const { loadNewest, loadOlder, loadNewer, loadAround } = partition
  const ranges = useLive(partition.ranges)
  return {
    status: useLive(partition.status),
    ranges,
    hasOlder: ranges.at(-1)?.hasOlder ?? false,
    loadNewest, loadOlder, loadNewer, loadAround,
    partition,
  }
}

/** Generated queries can be written inline. React follows the open database,
 * SQL and bindings. Use a factory with dependencies for a custom request. */
export function useQuery<T>(query: Optional<ListQuery<T>>): { data: T[]; status: 'idle' | 'loading' | 'ready' }
export function useQuery<T>(query: () => Optional<Request<T[]>>, dependencies: readonly unknown[]): { data: T[]; status: 'idle' | 'loading' | 'ready' }
export function useQuery<T>(query: Optional<ListQuery<T>> | (() => Optional<Request<T[]>>), dependencies?: readonly unknown[]) {
  const value = useMemo(() => observe(typeof query === 'function' ? query() : query), dependencies ?? [query])
  return list(useLive(value))
}

/** Watch a read request, a first row or a count. A null input pauses the subscription. */
export function useRequest<T>(request: () => Optional<Request<T>>, dependencies: readonly unknown[]) {
  return useLive(useMemo(() => observe(request()), dependencies))
}
