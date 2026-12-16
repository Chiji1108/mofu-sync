import { idOf } from './workspace.ts'

// Who is in a workspace is changed on the server, and needs the network: to be shown as
// in, or as out, before the server has said so would be to promise what is not so yet.
// The row then comes to everyone's `members` as any other does.
const change = async (method: 'PUT' | 'DELETE', workspace: string, userId: string) => {
  const response = await fetch(`https://workspace.example/workspaces/${idOf(workspace)}/members/${encodeURIComponent(userId)}`, { method })
  if (response.status === 403) throw new Error('only an owner changes the members')
  if (!response.ok) throw new Error(`the members were not changed: ${response.status}`)
}

export const invite = (workspace: string, userId: string) => change('PUT', workspace, userId)
export const removeMember = (workspace: string, userId: string) => change('DELETE', workspace, userId)
