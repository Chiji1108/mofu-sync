// The client's proposed API over the one that is built, as far as the example asks for it. What is not built does nothing.
// What was held stays on this device: the client that is built does not count the days.

import type * as Proposed from '../../../../../packages/api/src/client.ts'
import type { HeldRange, Mofu, OperationOutcome, Partition, Status } from '../../../../../packages/client/src/index.ts'

export { PendingChangesError } from '../../../../../packages/client/src/index.ts'
export class UnavailableError extends Error {}

type Live<T> = Proposed.Live<T>
function live<T>(current: T, listen: (listener: (value: T) => void) => unknown): Live<T> {
  const told = new Set<() => void>()
  listen((value) => {
    current = value
    for (const changed of [...told]) changed()
  })
  return { get current() { return current }, subscribe: (changed) => (told.add(changed), () => void told.delete(changed)) }
}
const nothing = (): Live<any> => ({ current: none, subscribe: () => () => {} })
const none: never[] = []

const connections: Record<Status, Proposed.Connection> = { offline: 'offline', syncing: 'syncing', synced: 'synced', incompatible: 'incompatible', unauthenticated: 'unauthenticated', refused: 'noAccess', ended: 'deleted', clientUnconfirmed: 'offline' }
const failures = { gone: 'rowDeleted', removed: 'unknown', reset: 'notSent' } as const
const ranged = (r: HeldRange) => ({ ...r, hasOlder: r.after > 0, hasNewer: r.through !== null })

export function over(mofu: Mofu) {
  const actors = new Map<string, object>()
  const make = (id: string) => {
    const actor = mofu.actor(id)
    let holds = 0
    const hold = () => {
      if (holds++ === 0) void actor.connect()
      return () => void (--holds === 0 && actor.disconnect())
    }
    const connection = live<Proposed.Connection>('connecting', (say) => actor.status((s) => say(connections[s])))
    return {
      id, hold, connection,
      retry: () => void actor.connect(),
      waitForPendingWrites: actor.waitForPendingWrites.bind(actor),
      removeFromDevice: ({ discardChanges = false } = {}) => actor.letGo({ discard: discardChanges }),
      presence: () => ({ set: () => {}, others: nothing() }),
      broadcast: () => ({ send: () => {}, subscribe: () => () => {} }),
      attachments: { uploads: nothing() },
      partition(table: { _: { name: string } }, value: string) {
        const part: Partition = actor.partition((table as never as Record<symbol, string>)[Symbol.for('drizzle:Name')]!, value)
        const [load, stop] = [(asked: Promise<unknown>, signal?: AbortSignal) => Promise.race([asked.then(() => {}), new Promise<void>((_, no) => signal?.addEventListener('abort', () => no(signal.reason)))]), hold]
        const ranges = live<Proposed.HeldRange[]>(none, (say) => part.ranges((held) => say(held.map(ranged))))
        const status = live<Proposed.Status>('loading', (say) => {
          const look = () => say(ranges.current.length ? 'ready' : ['connecting', 'syncing', 'synced'].includes(connection.current) ? 'loading' : 'unavailable')
          ranges.subscribe(look)
          connection.subscribe(look)
        })
        return {
          status, ranges,
          hold: () => (void part.want(), stop()),
          loadNewest: ({ signal }: Proposed.Waiting = {}) => load(part.want(), signal),
          loadOlder: ({ range, signal }: { range?: HeldRange } & Proposed.Waiting = {}) => load(part.older(range), signal),
          loadNewer: (range: HeldRange, { signal }: Proposed.Waiting = {}) => load(part.newer(range), signal),
          loadAround: (arrival: number, { signal }: Proposed.Waiting = {}) => load(part.around(arrival), signal),
        }
      },
    }
  }
  return {
    actor(_: unknown, id: string) {
      if (!actors.has(id)) actors.set(id, make(id))
      return actors.get(id) as ReturnType<typeof make>
    },
    pending: live<{ kind: string; id: string }[]>([], (say) => mofu.pending((ids) => {
      // What was written is sent whether the app holds it or not.
      for (const id of ids) void mofu.actor(id).connect()
      say(ids.map((id) => ({ kind: 'workspace', id })))
    })),
    onFailedChange: (listener: (failed: object) => unknown) =>
      mofu.outcomes(({ actor, outcome, ...op }: OperationOutcome) =>
        listener({ ...op, actor: { kind: 'workspace', id: actor }, failure: outcome.kind === 'rejected' ? outcome : { kind: failures[outcome.kind] } })),
    close: () => mofu.close(),
  }
}
