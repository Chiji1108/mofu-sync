// The client in React. Each hook is a few lines over the client, which knows nothing of React.

import type { Actor, Connection, HeldRange, Live, Partition, PartitionOf, Status, Table } from '@mofu-sync/client'
import type { Definition } from '@mofu-sync/definition'
import { useEffect, useMemo, useSyncExternalStore } from 'react'

/** What something is now, and again whenever it changes. Rendered on a server, it is what it was then. */
export function useLive<T>(live: Live<T>): T {
  const now = () => live.current
  return useSyncExternalStore(live.subscribe, now, now)
}

/** Holds a sync actor while this is shown: the device stays connected to it. */
export function useActor<D extends Definition>(actor: Actor<D>): { status: Status; connection: Connection } {
  useEffect(() => actor.hold(), [actor])
  return { status: useLive(actor.status), connection: useLive(actor.connection) }
}

/**
 * Holds a partition while this is shown, and its actor with it. What it
 * gives is what the partition has: the functions are the partition's own, the
 * same from one render to the next, and may be taken off it.
 */
export function usePartition<D extends Definition, T extends Table>(
  actor: Actor<D>,
  ...of: PartitionOf<D, T>
): Pick<Partition, 'loadNewest' | 'loadOlder' | 'loadNewer' | 'loadAround'> & {
  status: Status
  ranges: HeldRange[]
  /** Whether there are older rows than the newest held: of the range `loadOlder()` goes on from. */
  hasOlder: boolean
  /** The partition itself, for what is not a component. It is the same for as long as the arguments are. */
  partition: Partition
} {
  // A table held by the page and not partitioned has no value.
  const [table, value] = of as unknown[]
  const partition = useMemo(() => actor.partition<T>(...of), [actor, table, value])
  useEffect(() => partition.hold(), [partition])
  const { loadNewest, loadOlder, loadNewer, loadAround } = partition
  const ranges = useLive(partition.ranges)
  return {
    status: useLive(partition.status),
    ranges,
    hasOlder: ranges.at(-1)?.hasOlder ?? false,
    loadNewest,
    loadOlder,
    loadNewer,
    loadAround,
    partition,
  }
}

/** Subscribe to a generated query for this component's lifetime. Include
 * all values used to build it in dependencies, just like useMemo. */
export function useQuery<T>(
  query: () => { watch(): Live<{ state: 'loading' } | { state: 'ready'; value: T[] } | { state: 'error'; error: unknown }> },
  dependencies: readonly unknown[],
) {
  const result = useLive(useMemo(() => query().watch(), dependencies))
  if (result.state === 'error') throw result.error
  return { data: result.state === 'ready' ? result.value : [], status: result.state }
}

/** Subscribe to a scalar, joined row or multi-table snapshot. Use an
 * explicit loading state so a missing row is a successful result. */
export function useRequest<T>(
  request: () => { watch(): Live<{ state: 'loading' } | { state: 'ready'; value: T } | { state: 'error'; error: unknown }> },
  dependencies: readonly unknown[],
) {
  return useLive(useMemo(() => request().watch(), dependencies))
}
