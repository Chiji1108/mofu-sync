import { db } from './db.ts'
import { lists, todos } from './sync.gen.ts'
import { me } from './sync.ts'

export async function addList(name: string) {
  const id = crypto.randomUUID()
  await db.insert(lists, { person: me(), id, name })
  return id
}
export const add = (listId: string, title: string) =>
  db.insert(todos, { person: me(), id: crypto.randomUUID(), listId, title, createdAt: Date.now() })
export const finish = (id: string) => db.from(todos).where({ id }).update({ done: true })
