import { sync } from './sync.ts'

// What is passed on and not stored. None of it is in a table, none of it
// is kept for someone who is offline, and none of it is promised to arrive.

/** Where a person is in the workspace, and whether they are typing there. */
export type Here = { channel: string | null; typing: boolean }
/** Something that happens once, for whoever is looking. */
export type Moment = { kind: 'celebrate'; taskId: string }

export async function join(show: (line: string) => void, celebrate: (taskId: string) => void) {
  const workspace = await sync.open('workspaces/design-team')

  // Say where this tab is. It replaces what was said before, and is gone
  // when the tab closes or loses the network.
  workspace.presence.set({ channel: 'development', typing: false })

  // Everyone else who is connected, as last heard. Who each one is comes
  // from the server, not from what they sent.
  workspace.presence.others((others) => {
    const typing = others.filter((o) => o.value.channel === 'development' && o.value.typing)
    show(typing.length ? `${typing.map((o) => o.identity).join(', ')} typing…` : '')
  })

  // Said once, to whoever is connected now.
  workspace.broadcast.on((moment) => {
    if (moment.kind === 'celebrate') celebrate(moment.taskId)
  })

  return {
    typing: (typing: boolean) => workspace.presence.set({ channel: 'development', typing }),
    done: (taskId: string) => workspace.broadcast.send({ kind: 'celebrate', taskId }),
  }
}
