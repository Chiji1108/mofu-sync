import { say } from './notices.ts'
import { sync } from './sync.ts'

export function listen() {
  // A change that did not hold. The row is already as the server has it;
  // this is for telling the person.
  return sync.told((told) => {
    switch (told.why.kind) {
      case 'rejected':
        return say(`${String(told.table)} was not saved: ${told.why.reason}`)
      case 'gone':
        return say(`${String(told.table)} was deleted before your change arrived`)
      case 'removed':
        return say(`a change to ${String(told.table)} may not have been saved`)
    }
  })
}
