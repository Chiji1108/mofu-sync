// The proposed API of @mofu-sync/d1, as types: the actors' rows as tables in
// D1, to be queried across every one of them.

import type { Definition } from './definition.ts'
import type { Stream } from '@mofu-sync/durable-objects'

/**
 * A Worker of its own, on a timer: it reads what the actors tell the stream, and keeps it in the database. Several may run at once.
 *
 * The tables it fills are those the actors name in `downstream`. Each has columns more: `actor`,
 * the id of the actor a row came from; `version`, of that actor, which is another whenever the row is; and the row's visibility:
 * `hiddenFrom`, a JSON list of the identities it is never sent to, and
 * `visibleTo`, a JSON list of the only ones it is sent to, or null.
 */
export declare function projection<Env>(
  options: (env: Env) => {
    from: Stream
    to: D1Database
    definition: Definition
    /**
     * Where the actors are, and the ids of all of them. Each is asked to `republish` where this is new, or was away for longer than
     * the stream keeps what it is told.
     */
    actors: { namespace: DurableObjectNamespace<any>; ids(): Promise<string[]> }
  },
): ExportedHandler<Env>
