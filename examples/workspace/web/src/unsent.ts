import { sync } from './sync.ts'

/** The sync actors that have not answered everything written here, as last said. */
export let unsent: string[] = []

export function sendWhatWaits() {
  // A workspace that is not on the screen may have changes to send.
  return sync.pending((names) => {
    unsent = names
    for (const name of names) void sync.actor(name).connect()
  })
}
