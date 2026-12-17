// The proposed API of @mofu-sync/react, as types. Each is a few lines over
// the client, which knows nothing of React.

import type { Actor, Connection, Definition, HeldRange, Live, Partition, PartitionOf, Status, Table } from './client.ts'

/** What something is now, and again whenever it changes. */
export declare function useLive<T>(live: Live<T>): T

/** Holds a sync actor while this is shown: the device stays connected to it. */
export declare function useActor<D extends Definition>(actor: Actor<D>): { status: Status; connection: Connection }

/**
 * Holds a partition while this is shown, and its actor with it. What it
 * gives is what the partition has: the functions are the partition's own, the
 * same from one render to the next, and may be taken off it.
 */
export declare function usePartition<D extends Definition, T extends Table>(
  actor: Actor<D>,
  ...of: PartitionOf<D, T>
): Pick<Partition, 'loadNewest' | 'loadOlder' | 'loadNewer' | 'loadAround'> & {
  status: Status
  ranges: HeldRange[]
  /** Whether there are older rows than the newest held: of the range `loadOlder()` goes on from. */
  hasOlder: boolean
  /** The partition itself, for what is not a component. It is the same for as long as the arguments are. */
  partition: Partition
}
