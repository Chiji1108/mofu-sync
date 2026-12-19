import { useActor } from '@mofu-sync/react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Link, Outlet, createFileRoute } from '@tanstack/react-router'
import { eq } from 'drizzle-orm'
import { useReactiveQuery } from 'sqlocal/react'
import { Celebration } from '../Celebration.tsx'
import { Members } from '../Members.tsx'
import { Search } from '../Search.tsx'
import { SyncStatus } from '../SyncStatus.tsx'
import { Waiting } from '../Waiting.tsx'
import { Tasks } from '../Tasks.tsx'
import { Badge } from '@/components/ui/badge'
import { client, db } from '../db.ts'
import { useUnread } from '../reading.ts'
import { channels } from '../schema.ts'
import { workspace } from '../sync.gen.ts'
import { sync } from '../sync.ts'
import { useWorkspace } from '../workspace.ts'

export const Route = createFileRoute('/workspaces/$id')({
  loader: ({ params }) => sync.actor(workspace, params.id),
  // Another workspace is another screen: a query keeps to the one it was made for.
  remountDeps: ({ params }) => params,
  component: Workspace,
})

function Workspace() {
  const workspace = useWorkspace()
  const { id } = workspace
  // While it is on the screen, this device stays connected to it.
  useActor(workspace)
  const { data } = useReactiveQuery(client, db.select().from(channels).where(eq(channels.workspace, id)))
  const unread = useUnread(id)

  return (
    <>
      <SyncStatus />
      <Waiting />
      <Celebration />
      <Card>
        <CardHeader>
          <CardTitle>Tasks</CardTitle>
        </CardHeader>
        <CardContent>
          <Tasks />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Channels</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <Search channels={data} />
          <nav className="flex gap-3 text-sm">
            {data.map((channel) => (
              <Link
                key={channel.id}
                to="/workspaces/$id/channels/$channelId"
                params={{ id, channelId: channel.id }}
                activeProps={{ className: 'font-semibold' }}
              >
                # {channel.name} {unread[channel.id] ? <Badge>{unread[channel.id]}</Badge> : null}
              </Link>
            ))}
          </nav>
          <Outlet />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Members</CardTitle>
        </CardHeader>
        <CardContent>
          <Members />
        </CardContent>
      </Card>
    </>
  )
}
