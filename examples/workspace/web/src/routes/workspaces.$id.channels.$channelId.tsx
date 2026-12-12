import { createFileRoute } from '@tanstack/react-router'
import { Channel } from '../Channel.tsx'

// One channel of the workspace, shown inside its screen.
export const Route = createFileRoute('/workspaces/$id/channels/$channelId')({
  component: () => <Channel id={Route.useParams().channelId} />,
})
