import { eq, sql } from 'drizzle-orm'
import { db } from './db.ts'
import { tasks } from './schema.ts'

const workspace = 'workspaces/design-team'

// Every write is an ordinary write of the app's, through Drizzle.

export async function addTask(title: string) {
  // The key is made here, at random, so that it can be made offline.
  await db.insert(tasks).values({ id: crypto.randomUUID(), workspace, title })
}

export async function rename(id: string, title: string) {
  await db.update(tasks).set({ title }).where(eq(tasks.id, id))
}

export async function setDone(id: string, done: boolean) {
  await db.update(tasks).set({ done }).where(eq(tasks.id, id))
}

export async function assign(id: string, assignee: string | null) {
  await db.update(tasks).set({ assignee }).where(eq(tasks.id, id))
}

export async function vote(id: string) {
  await db.update(tasks).set({ votes: sql`${tasks.votes} + 1` }).where(eq(tasks.id, id))
}

export async function remove(id: string) {
  await db.delete(tasks).where(eq(tasks.id, id))
}
