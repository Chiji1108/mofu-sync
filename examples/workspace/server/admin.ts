import { d1 } from '@mofu-sync/d1'
import { actors, end, restore } from '@mofu-sync/durable-objects'

type Env = { WORKSPACES: DurableObjectNamespace; CONTROL: D1Database }

// What an operator does to a workspace. Nothing here is reached by a device.

export async function restoreWorkspace(env: Env, workspace: string, to: Date) {
  // The epoch is raised first, then the actor goes back; every device takes it whole.
  await restore({ actors: env.WORKSPACES, name: workspace, control: d1(env.CONTROL), to })
}

export async function close(env: Env, workspace: string) {
  // Marked ended, said downstream, and only then deleted.
  await end({ actors: env.WORKSPACES, name: workspace, control: d1(env.CONTROL) })
}

export async function live(env: Env) {
  return (await actors(d1(env.CONTROL))).filter((a) => a.state === 'live')
}
