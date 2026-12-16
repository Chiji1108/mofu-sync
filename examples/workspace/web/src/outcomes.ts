import { say } from './notices.ts'
import { sync } from './sync.ts'
import { keep } from './unsaved.ts'

export function listen() {
  // An operation that was not applied. The row is already as the server has it;
  // this is for telling the person.
  return sync.outcomes(async (op) => {
    // The words of a message are kept, and shown where they were written (unsaved.ts).
    if (await keep(op)) return
    switch (op.outcome.kind) {
      case 'rejected':
        return say(`${String(op.table)} was not saved: ${op.outcome.reason}`)
      case 'gone':
        return say(`${String(op.table)} was deleted before your change arrived`)
      case 'removed':
        return say(`a change to ${String(op.table)} may not have been saved`)
      case 'reset':
        return say(`a change to ${String(op.table)} was not sent, and will not be`)
    }
  })
}
