import type { Actor } from '@mofu-sync/client'
import { getRouteApi } from '@tanstack/react-router'
import type { workspace } from './sync.gen.ts'

/** A workspace, as this device has it. */
export type Workspace = Actor<typeof workspace>

const route = getRouteApi('/workspaces/$id')

/** The workspace this screen is in. */
export const useWorkspace = () => route.useLoaderData()
