import { sync } from './sync.ts'

export function sendWhatWaits() {
  // A workspace that is not on the screen may have changes to send.
  return sync.pending((names) => {
    for (const name of names) void sync.actor(name).connect()
  })
}
