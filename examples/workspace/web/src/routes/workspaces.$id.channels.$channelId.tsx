import { createFileRoute } from '@tanstack/react-router'
import { Channel } from '../Channel.tsx'

// One channel of the workspace, shown inside its screen.
export const Route = createFileRoute('/workspaces/$id/channels/$channelId')({
  // Another channel is another screen: a query keeps to the channel it was made for.
  remountDeps: ({ params }) => params,
  component: () => <Channel id={Route.useParams().channelId} />,
})
