import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { MyTasks } from '../MyTasks.tsx'
import { createWorkspace } from '../workspaces.ts'

// Where the app opens: the person's tasks from every workspace, and a way
// to make a workspace.
export const Route = createFileRoute('/')({ component: Home })

function Home() {
  const navigate = useNavigate()

  return (
    <Card>
      <CardHeader>
        <CardTitle>My tasks</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <MyTasks />
        <Button
          className="self-start"
          onClick={async () => {
            // The app goes there, and the route holds whatever the address names.
            const id = await createWorkspace()
            await navigate({ to: '/workspaces/$id', params: { id } })
          }}
        >
          New workspace
        </Button>
      </CardContent>
    </Card>
  )
}
