import { authClient } from './session.ts'

// A workspace is made on the server, which is where its first member is
// written. It needs the network, once.
export async function createWorkspace() {
  const session = await authClient.getSession()
  if (!session.data) throw new Error('sign in to make a workspace')
  const response = await fetch('https://workspace.example/workspaces', {
    method: 'POST',
    headers: { authorization: `Bearer ${session.data.session.token}` },
  })
  if (!response.ok) throw new Error(`the workspace was not made: ${response.status}`)
  const { name } = (await response.json()) as { name: string }
  // The app goes there: workspace.ts opens whatever the address names.
  location.search = `?workspace=${name}`
}
