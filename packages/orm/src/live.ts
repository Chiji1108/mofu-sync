// Shared by the view bindings. Importing this file never starts a database
// or pulls a framework, SQLite or the networking client into a server render.
import type { Actor, Definition, Live, Partition } from '@mofu-sync/client'
import type { Snapshot } from './index.ts'

export type Source<T> = T | (() => T)
export type Request<T> = { watch(): Live<Snapshot<T>> } | Live<Snapshot<T>>
export type Optional<T> = T | null | undefined
export type State<T> = Snapshot<T> | { state: 'idle' }
export type ListQuery<T> = { all(): Promise<T[]>; watch(): Live<Snapshot<T[]>> }

const idle: Live<{ state: 'idle' }> = { current: { state: 'idle' }, subscribe: () => () => {} }

export function read<T extends object>(source: Source<T>): T {
  return typeof source === 'function' ? source() : source
}

export function observe<T>(query: Optional<Request<T>>): Live<State<T>> {
  if (query == null) return idle
  return 'watch' in query ? query.watch() : query
}

const empty: never[] = []
Object.freeze(empty)

export function list<T>(current: State<T[]>) {
  if (current.state === 'error') throw current.error
  return { data: current.state === 'ready' ? current.value : empty, status: current.state }
}

type Held = Pick<Actor<Definition>, 'status' | 'connection' | 'hold'>
export type ActorSource = Held | { readonly actor: Held }
export function actorOf(source: ActorSource) {
  return 'actor' in source ? source.actor : source
}

/** Destructuring a paging action is safe even when its source changes. */
export function actions(get: () => Partition): Pick<Partition, 'loadNewest' | 'loadOlder' | 'loadNewer' | 'loadAround'> {
  return {
    loadNewest: (...args) => get().loadNewest(...args),
    loadOlder: (...args) => get().loadOlder(...args),
    loadNewer: (...args) => get().loadNewer(...args),
    loadAround: (...args) => get().loadAround(...args),
  }
}
