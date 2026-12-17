// `@mofu-sync/react` as it was tried on a client that has the proposed API.

import type * as Proposed from '../../../../../packages/api/src/react.ts'
import { useEffect, useMemo, useSyncExternalStore } from 'react'

export const useLive: typeof Proposed.useLive = (live) => useSyncExternalStore(live.subscribe, () => live.current)

export function useActor(actor: any) {
  useEffect(() => actor.hold(), [actor])
  return { connection: useLive(actor.connection) }
}

export function usePartition(actor: any, table: object, value: string) {
  const partition = useMemo(() => actor.partition(table, value), [actor, table, value])
  useEffect(() => partition.hold(), [partition])
  const { loadNewest, loadOlder, loadNewer, loadAround } = partition
  const ranges = useLive<any>(partition.ranges)
  return { status: useLive(partition.status), ranges, hasOlder: !!ranges[0]?.hasOlder, loadNewest, loadOlder, loadNewer, loadAround, partition }
}
