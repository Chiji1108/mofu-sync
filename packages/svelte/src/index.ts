// The client in Svelte. Each function is a few lines over the client, which knows nothing of Svelte.
//
// What is given back is read as `.current`, or as a property, where it is used: `{connection.current}`. Taken apart at
// the top of a component (`const { status } = useActor(actor)`) it is read once, and does not change.

import type { Actor, Connection, HeldRange, Live, Partition, PartitionOf, Status, Table } from '@mofu-sync/client'
import type { Definition } from '@mofu-sync/definition'
import { onMount } from 'svelte'
import { createSubscriber } from 'svelte/reactivity'

/** What something is now, and again whenever it changes: whatever reads `current` is run again. */
export function useLive<T>(live: Live<T>): { readonly current: T } {
  const subscribe = createSubscriber((update) => live.subscribe(update))
  return {
    get current() {
      subscribe()
      return live.current
    },
  }
}

/** Holds a sync actor while the component is shown: the device stays connected to it. */
export function useActor<D extends Definition>(actor: Actor<D>): { readonly status: Status; readonly connection: Connection } {
  onMount(() => actor.hold())
  const [status, connection] = [useLive(actor.status), useLive(actor.connection)]
  return {
    get status() {
      return status.current
    },
    get connection() {
      return connection.current
    },
  }
}

/**
 * Holds a partition while the component is shown, and its actor with it. The functions are the partition's own, and may be
 * taken off it. The partition is the one the arguments named as the component was made: a component that shows another is
 * put in a `{#key}` block, and so made again.
 */
export function usePartition<D extends Definition, T extends Table>(
  actor: Actor<D>,
  ...of: PartitionOf<D, T>
): Pick<Partition, 'loadNewest' | 'loadOlder' | 'loadNewer' | 'loadAround'> & {
  readonly status: Status
  readonly ranges: HeldRange[]
  /** Whether there are older rows than the newest held: of the range `loadOlder()` goes on from. */
  readonly hasOlder: boolean
  /** The partition itself, for what is not a component. */
  partition: Partition
} {
  const partition = actor.partition<T>(...of)
  onMount(() => partition.hold())
  const { loadNewest, loadOlder, loadNewer, loadAround } = partition
  const [status, ranges] = [useLive(partition.status), useLive(partition.ranges)]
  return {
    get status() {
      return status.current
    },
    get ranges() {
      return ranges.current
    },
    get hasOlder() {
      return ranges.current.at(-1)?.hasOlder ?? false
    },
    loadNewest,
    loadOlder,
    loadNewer,
    loadAround,
    partition,
  }
}
