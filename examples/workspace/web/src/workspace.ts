import { getRouteApi } from '@tanstack/react-router'
import type { sync } from './sync.ts'

/** A workspace this device holds: the sync actor of that name. */
export type Workspace = ReturnType<typeof sync.actor>

const route = getRouteApi('/workspaces/$id')

/** The workspace this screen is in: its name, and the sync actor held for it. */
export const useWorkspace = () => route.useLoaderData()

/** The part of a workspace's name that goes in the address: workspaces/3f9c… is at /workspaces/3f9c… */
export const idOf = (name: string) => name.slice('workspaces/'.length)
