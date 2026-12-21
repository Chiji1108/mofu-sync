import type { Live, Partition } from '@mofu-sync/client'
import { actions, actorOf, list, observe, type ActorSource, type Optional, type Request } from '@mofu-sync/orm/live'
import { computed, onActivated, onDeactivated, onMounted, onUnmounted, shallowRef, toValue, watch, type MaybeRefOrGetter } from 'vue'

// Start only on the client. KeepAlive can take a component out of the
// visible tree without unmounting it. Do not hold that actor while away.
function mounted<T>(source: () => T, start: (value: T) => () => void) {
  let stop: (() => void) | undefined
  const begin = () => {
    stop ??= watch(source, (value, _, cleanup) => cleanup(start(value)), { immediate: true, flush: 'sync' })
  }
  const end = () => {
    stop?.()
    stop = undefined
  }
  onMounted(begin)
  onActivated(begin)
  onDeactivated(end)
  onUnmounted(end)
}

/** Pass a Live, ref or getter. Generated records stay plain, including BLOBs. */
export function useLive<T>(source: MaybeRefOrGetter<Live<T>>) {
  const current = computed(() => toValue(source))
  const revision = shallowRef(0)
  const update = () => { revision.value++ }
  mounted(() => current.value, live => {
    const stop = live.subscribe(update)
    update()
    return stop
  })
  return computed(() => {
    void revision.value
    return current.value.current
  })
}

export function useRequest<T>(source: MaybeRefOrGetter<Optional<Request<T>>>) {
  return useLive(() => observe(toValue(source)))
}

export function useQuery<T>(source: MaybeRefOrGetter<Optional<Request<T[]>>>) {
  const snapshot = useRequest(source)
  const result = computed(() => list(snapshot.value))
  return { data: computed(() => result.value.data), status: computed(() => result.value.status) }
}

export function useActor(source: MaybeRefOrGetter<ActorSource>) {
  const actor = computed(() => actorOf(toValue(source)))
  mounted(() => actor.value, value => value.hold())
  return { status: useLive(() => actor.value.status), connection: useLive(() => actor.value.connection) }
}

export function usePartition(source: MaybeRefOrGetter<Partition>) {
  const partition = computed(() => toValue(source))
  mounted(() => partition.value, value => value.hold())
  const ranges = useLive(() => partition.value.ranges)
  return {
    status: useLive(() => partition.value.status),
    ranges,
    hasOlder: computed(() => ranges.value.at(-1)?.hasOlder ?? false),
    ...actions(() => partition.value),
    partition,
  }
}
