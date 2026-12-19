import { say } from './notices.ts'
import { sync } from './sync.ts'
import { keep } from './unsaved.ts'

// A change the server did not apply. The row is already as the server has it; this is for telling the person.
export const listen = () =>
  sync.onFailedChange(async (failed, tx) => {
    // The words of a message are kept, and shown where they were written (unsaved.ts).
    if (await keep(failed, tx)) return
    const { table, failure } = failed
    switch (failure.kind) {
      case 'rejected':
        return say(`${table} was not saved: ${failure.reason}`)
      case 'rowDeleted':
        return say(`${table} was deleted before your change arrived`)
      case 'unknown':
        return say(`a change to ${table} may not have been saved`)
      case 'notSent':
        return say(`a change to ${table} was not sent, and will not be`)
    }
  })
