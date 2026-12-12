import { and, eq } from 'drizzle-orm'
import { db } from './db.ts'
import { members } from './schema.ts'

// The members are a table like any other. Whether a write to it holds is
// the server's to say: only an owner's does.

export async function invite(workspace: string, userId: string) {
  await db.insert(members).values({ workspace, userId, role: 'member' })
}

export async function removeMember(workspace: string, userId: string) {
  await db.delete(members).where(and(eq(members.workspace, workspace), eq(members.userId, userId)))
}
