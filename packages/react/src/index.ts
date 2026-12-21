'use client'
import type { Snapshot } from '@mofu-sync/orm'
import type { Live, Partition } from '@mofu-sync/client'
import { actorOf, list, observe, type ActorSource, type ListQuery, type Optional, type Request, type State } from '@mofu-sync/orm/live'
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

function useObserved<T>(source: Optional<Request<T>> | (() => Optional<Request<T>>), dependencies?: readonly unknown[]) {
  const live = useMemo(() => observe(typeof source === 'function' ? source() : source), dependencies ?? [source])
  return useLive(live)
}

/** Generated queries can be written inline. React follows the open database,
 * SQL and bindings. Use a factory with dependencies for a custom request. */
export function useQuery<T>(query: Optional<ListQuery<T>>): { data: T[]; status: 'idle' | 'loading' | 'ready' }
export function useQuery<T>(query: () => Optional<Request<T[]>>, dependencies: readonly unknown[]): { data: T[]; status: 'idle' | 'loading' | 'ready' }
export function useQuery<T>(query: Optional<ListQuery<T>> | (() => Optional<Request<T[]>>), dependencies?: readonly unknown[]) {
  return list(useObserved(query, dependencies))
}

/** Pass watchFirst(), watchCount() or a generated selection directly.
 * Construct custom read requests in a factory keyed by their dependencies. */
export function useRequest<T>(request: Optional<Live<Snapshot<T>>>): State<T>
export function useRequest<T>(request: Optional<ListQuery<T>>): State<T[]>
export function useRequest<T>(request: () => Optional<Request<T>>, dependencies: readonly unknown[]): State<T>
export function useRequest<T>(request: Optional<Request<T>> | (() => Optional<Request<T>>), dependencies?: readonly unknown[]) {
  return useObserved(request, dependencies)
}
