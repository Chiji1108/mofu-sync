// The client in Vue. Each composable is a few lines over the client, which knows nothing of Vue.
//
// They are for a component's setup: what they begin, they begin when the component is mounted. Called anywhere else (a store,
// an effect scope) they begin nothing. There, subscribe to the `Live` itself.

import type { Actor, Connection, HeldRange, Live, Partition, PartitionOf, Status, Table } from '@mofu-sync/client'
import type { Definition } from '@mofu-sync/definition'
import { computed, onMounted, onUnmounted, shallowRef, type ComputedRef, type ShallowRef } from 'vue'

/** From when the component is put on a page until it is taken off. On a server it never is, and nothing is begun there to be left behind. */
function whileMounted(begin: () => () => void) {
  let end: (() => void) | undefined
  onMounted(() => (end = begin()))
  onUnmounted(() => end?.())
}

/** What something is now, and again whenever it changes. */
export function useLive<T>(live: Live<T>): Readonly<ShallowRef<T>> {
  const value = shallowRef(live.current)
  const read = () => (value.value = live.current)
  // Read again as it begins to listen: it may have changed since the component was set up.
  whileMounted(() => (read(), live.subscribe(read)))
  return value
}

/** Holds a sync actor while the component is: the device stays connected to it. */
export function useActor<D extends Definition>(
  actor: Actor<D>,
): { status: Readonly<ShallowRef<Status>>; connection: Readonly<ShallowRef<Connection>> } {
  whileMounted(() => actor.hold())
  return { status: useLive(actor.status), connection: useLive(actor.connection) }
}

/**
 * Holds a partition while the component is, and its actor with it. The functions are the partition's own, and may be taken
 * off it. The partition is the one the arguments named as the component was set up: a component that shows another is given
 * a `key`, and so set up again.
 */
export function usePartition<D extends Definition, T extends Table>(
  actor: Actor<D>,
  ...of: PartitionOf<D, T>
): Pick<Partition, 'loadNewest' | 'loadOlder' | 'loadNewer' | 'loadAround'> & {
  status: Readonly<ShallowRef<Status>>
  ranges: Readonly<ShallowRef<HeldRange[]>>
  /** Whether there are older rows than the newest held: of the range `loadOlder()` goes on from. */
  hasOlder: ComputedRef<boolean>
  /** The partition itself, for what is not a component. */
  partition: Partition
} {
  const partition = actor.partition<T>(...of)
  whileMounted(() => partition.hold())
  const { loadNewest, loadOlder, loadNewer, loadAround } = partition
  const ranges = useLive(partition.ranges)
  return {
    status: useLive(partition.status),
    ranges,
    hasOlder: computed(() => ranges.value.at(-1)?.hasOlder ?? false),
    loadNewest,
    loadOlder,
    loadNewer,
    loadAround,
    partition,
  }
}
