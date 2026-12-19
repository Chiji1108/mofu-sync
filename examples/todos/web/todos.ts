import { eq } from 'drizzle-orm'
import { db } from './db.ts'
import { lists, todos } from './schema.ts'
import { me } from './sync.ts'

// Ordinary writes. With nobody signed in `me()` is null, and the row is on this device alone.

export async function addList(name: string) {
  const id = crypto.randomUUID()
  await db.insert(lists).values({ person: me(), id, name })
  return id
}
export const add = (listId: string, title: string) =>
  db.insert(todos).values({ person: me(), id: crypto.randomUUID(), listId, title, createdAt: Date.now() })
export const finish = (id: string) => db.update(todos).set({ done: true }).where(eq(todos.id, id))
