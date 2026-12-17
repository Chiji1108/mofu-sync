import type { Workspace } from './workspace.ts'

// What is relayed and not stored. None of it is in a table, none of it
// is kept for someone who is offline, and none of it is promised to arrive.

/** Where a person is in the workspace, and whether they are typing there. */
export const presenceOf = (workspace: Workspace) => workspace.presence<{ channel: string | null; typing: boolean }>()

/** Something that happens once, for whoever is looking. */
export const momentsOf = (workspace: Workspace) => workspace.broadcast<{ kind: 'celebrate'; taskId: string }>()
