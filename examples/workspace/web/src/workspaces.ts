// A workspace is made on the server, which is where its first member is
// written. It needs the network, once. What comes back goes in the address.
export async function createWorkspace() {
  const response = await fetch('https://workspace.example/workspaces', { method: 'POST' })
  if (response.status === 401) throw new Error('sign in to make a workspace')
  if (!response.ok) throw new Error(`the workspace was not made: ${response.status}`)
  const { id } = (await response.json()) as { id: string }
  return id
}
