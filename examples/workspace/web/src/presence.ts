import type { Workspace } from './workspace.ts'

// What is passed on and not stored. None of it is in a table, none of it
// is kept for someone who is offline, and none of it is promised to arrive.

/** Where a person is in the workspace, and whether they are typing there. */
export type Here = { channel: string | null; typing: boolean }
/** Something that happens once, for whoever is looking. */
export type Moment = { kind: 'celebrate'; taskId: string }

// Say where this tab is. It replaces what was said before, and is gone
// when the tab closes or loses the network.
export const here = (workspace: Workspace, channel: string | null, typing = false) =>
  workspace.presence.set({ channel, typing })

// Who is typing in a channel, of everyone else who is connected, as last
// heard. Who each one is comes from the server, not from what they sent.
export const typingIn = (workspace: Workspace, channel: string, show: (who: string[]) => void) =>
  workspace.presence.others((others) =>
    show(others.filter((o) => o.value.channel === channel && o.value.typing).map((o) => o.identity)),
  )

// Said once, to whoever is connected now.
export const celebrated = (workspace: Workspace, show: (taskId: string) => void) =>
  workspace.broadcast.on((moment) => {
    if (moment.kind === 'celebrate') show(moment.taskId)
  })
