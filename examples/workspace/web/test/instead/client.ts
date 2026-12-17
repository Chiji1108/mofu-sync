// The client as it is built, under the names the proposed API has for its parts and its tables. What is not built does nothing.

import type * as Proposed from '../../../../../packages/api/src/client.ts'
import { mofu as open, type Mofu, type Options, type OperationOutcome } from '../../../../../packages/client/src/index.ts'
import { built } from '../built.ts'

export { PendingChangesError, UnavailableError } from '../../../../../packages/client/src/index.ts'

const none: never[] = []
const nothing = { current: none, subscribe: () => () => {} }
const failures = { gone: 'rowDeleted', removed: 'unknown', reset: 'notSent' } as const
type Named = Record<symbol, string>
const nameOf = (table: object) => (table as Named)[Symbol.for('drizzle:Name')]!
/** Something that changes, seen otherwise. What is seen is the same for as long as what it is made of is. */
function seen<T, U>(live: Proposed.Live<T>, as: (value: T) => U): Proposed.Live<U> {
  let [was, is] = [live.current, as(live.current)]
  return { get current() { return live.current === was ? is : (is = as((was = live.current))) }, subscribe: live.subscribe }
}

/** `mofu()` as it is proposed, of one definition. What only a test says is `more`. */
export async function mofu({ migrate, identity, definitions: [of], database, server }: { database: Options['database']; migrate?(): Promise<unknown>; identity: string; definitions: readonly Options['tables']['definition'][]; server: string }, more: Partial<Options> = {}) {
  await migrate?.()
  const definition = built(of!)
  const { actor } = definition.manifest
  return over(await open({ database, account: identity, tables: { definition, actor }, server: `${server}/${actor}`, ...more }), actor)
}

function over(mofu: Mofu, kind: string) {
  const actors = new Map<string, object>()
  const make = (id: string) => {
    const actor = mofu.actor(id)
    const partitions = new Map<object, object>()
    return {
      id,
      connection: actor.connection,
      hold: () => actor.hold(),
      retry: () => actor.retry(),
      waitForPendingWrites: (options?: Proposed.Waiting) => actor.waitForPendingWrites(options),
      removeFromDevice: (options?: { discardChanges?: boolean }) => actor.removeFromDevice(options),
      presence: () => ({ set: () => {}, others: nothing }),
      broadcast: () => ({ send: () => {}, subscribe: () => () => {} }),
      attachments: { uploads: nothing },
      partition(table: object, value: string) {
        const built = actor.partition(nameOf(table), value)
        if (!partitions.has(built)) partitions.set(built, Object.assign(Object.create(built), {
          ranges: seen(built.ranges, (held) => held.map((r) => ({ ...r, hasOlder: r.after > 0, hasNewer: r.through !== null }))),
          hold: () => built.hold(),
        }))
        return partitions.get(built) as Omit<typeof built, 'ranges'> & { ranges: Proposed.Live<Proposed.HeldRange[]> }
      },
    }
  }
  const waiting: Proposed.Live<string[]> & { current: string[] } = { current: none, subscribe: (changed) => mofu.pending((ids) => ((waiting.current = ids), changed())) }
  mofu.pending((ids) => (waiting.current = ids))
  return {
    actor(_: unknown, id: string) {
      if (!actors.has(id)) actors.set(id, make(id))
      return actors.get(id) as ReturnType<typeof make>
    },
    pending: seen(waiting, (ids) => ids.map((id) => ({ kind, id }))),
    onFailedChange: (listener: (failed: object) => unknown) =>
      mofu.outcomes(({ actor, outcome, ...op }: OperationOutcome) =>
        listener({ ...op, actor: { kind, id: actor }, failure: outcome.kind === 'rejected' ? outcome : { kind: failures[outcome.kind] } })),
    close: () => mofu.close(),
  }
}
