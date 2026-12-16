import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Link, Outlet, createFileRoute } from '@tanstack/react-router'
import { eq } from 'drizzle-orm'
import { useReactiveQuery } from 'sqlocal/react'
import { Celebration } from '../Celebration.tsx'
import { Search } from '../Search.tsx'
import { SyncStatus } from '../SyncStatus.tsx'
import { Waiting } from '../Waiting.tsx'
import { Tasks } from '../Tasks.tsx'
import { Badge } from '@/components/ui/badge'
import { client, db } from '../db.ts'
import { useUnread } from '../reading.ts'
import { channels } from '../schema.ts'
import { sync } from '../sync.ts'

// One workspace: /workspaces/3f9c… is the workspace named workspaces/3f9c….
export const Route = createFileRoute('/workspaces/$id')({
  // Going there holds it: its rows arrive in the app's tables, and what
  // the app writes there is sent.
  loader: async ({ params }) => {
    const name = `workspaces/${params.id}`
    const actor = sync.actor(name)
    await actor.connect()
    return { name, actor }
  },
  // Another workspace is another screen: a query keeps to the one it was made for.
  remountDeps: ({ params }) => params,
  component: Workspace,
})

function Workspace() {
  const { id } = Route.useParams()
  const { name } = Route.useLoaderData()
  const { data } = useReactiveQuery(client, db.select().from(channels).where(eq(channels.workspace, name)))
  const unread = useUnread(name)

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
    </>
  )
}
