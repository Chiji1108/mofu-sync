import type { Status } from '@mofu-sync/client'
import { getRouteApi } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import type { sync } from './sync.ts'

/** A workspace this device holds: the sync actor of that name. */
export type Workspace = ReturnType<typeof sync.actor>

const route = getRouteApi('/workspaces/$id')

/** The workspace this screen is in: its name, and the sync actor held for it. */
export const useWorkspace = () => route.useLoaderData()

/** How this device stands with a workspace, as it changes. */
export function useStatus(actor: Workspace) {
  const [status, setStatus] = useState<Status>('offline')
  useEffect(() => actor.status(setStatus), [actor])
  return status
}

/** The part of a workspace's name that goes in the address: workspaces/3f9c… is at /workspaces/3f9c… */
export const idOf = (name: string) => name.slice('workspaces/'.length)
