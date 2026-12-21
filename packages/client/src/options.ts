import type { Stopped } from './types.ts'

/** The database is another person's. Nothing of it was changed, and the app's migrations were not run on it. */
export class AnotherIdentityError extends Error {}

/** What was waited for does not come by waiting. Nothing on the device was changed by it. */
export class UnavailableError extends Error {
  readonly reason: Stopped
  constructor(reason: Stopped) {
    super(reason === 'localConflict'
      ? 'SQLite rejected a received change. Check local constraints and existing keys, then retry sync.'
      : `it cannot come: ${reason}`)
    this.reason = reason
  }
}

/** What only this device has would be lost. Nothing was changed. */
export class PendingChangesError extends Error {
  /** A change the actor has not answered, sent or not. `waitForPendingWrites` waits for it. */
  readonly writes: boolean = true
  /** A file the server is not known to have: on its way, or rejected, for which no wait helps. `uploads` says which. */
  readonly uploads: boolean = false
}

export function checkInterval(interval: number | false | undefined) {
  if (typeof interval === 'number' && (!Number.isSafeInteger(interval) || interval < 1 || interval > 2147483647))
    throw new Error('pollInterval must be a positive timer interval in milliseconds')
}
