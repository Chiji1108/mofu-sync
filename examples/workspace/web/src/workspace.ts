import { sync } from './sync.ts'

// Hold the workspace. Its tasks arrive in the app's table, and what the
// app writes there is sent.
export const workspace = await sync.open('workspaces/design-team')
