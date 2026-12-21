// The client in Solid. Each primitive is a few lines over the client, which knows nothing of Solid.

import type { Actor, Connection, HeldRange, Live, Partition, PartitionOf, Status, Table } from '@mofu-sync/client'
import type { Definition } from '@mofu-sync/definition'
import { createSignal, onSettled, type Accessor } from 'solid-js'

/** What something is now, and again whenever it changes. */
export function useLive<T>(live: Live<T>): Accessor<T> {
  // The value stays where it is, and what is kept is that it changed: a signal reads a function it is given as a way to its value.
  const [changes, changed] = createSignal(0)
  const again = () => changed((n) => n + 1)
  // Once the component is on a page, which on a server it never is. It may have changed since it was first read.
  onSettled(() => (again(), live.subscribe(again)))
  return () => (changes(), live.current)
}

/** Holds a sync actor while the component is: the device stays connected to it. */
export function useActor<D extends Definition>(actor: Actor<D>): { status: Accessor<Status>; connection: Accessor<Connection> } {
  onSettled(() => actor.hold())
  return { status: useLive(actor.status), connection: useLive(actor.connection) }
}

/**
 * Holds a partition while the component is, and its actor with it. The functions are the partition's own, and may be taken
 * off it. The partition is the one the arguments named as the component was made: a component that shows another is made
 * again, in a keyed `<Show>`.
 */
export function usePartition<D extends Definition, T extends Table>(
  actor: Actor<D>,
  ...of: PartitionOf<D, T>
): Pick<Partition, 'loadNewest' | 'loadOlder' | 'loadNewer' | 'loadAround'> & {
  status: Accessor<Status>
  ranges: Accessor<HeldRange[]>
  /** Whether there are older rows than the newest held: of the range `loadOlder()` goes on from. */
  hasOlder: Accessor<boolean>
  /** The partition itself, for what is not a component. */
  partition: Partition
} {
  const partition = actor.partition<T>(...of)
  onSettled(() => partition.hold())
  const { loadNewest, loadOlder, loadNewer, loadAround } = partition
  const ranges = useLive(partition.ranges)
  return {
    status: useLive(partition.status),
    ranges,
    hasOlder: () => ranges().at(-1)?.hasOlder ?? false,
    loadNewest,
    loadOlder,
    loadNewer,
    loadAround,
    partition,
  }
}
