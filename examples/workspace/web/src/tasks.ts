import { add } from '@mofu-sync/orm'
import { db } from './db.ts'
import { tasks } from './schema.ts'

export async function addTask(workspace: string, title: string) {
  // The key is made here, at random, so that it can be made offline.
  await db.insert(tasks, { id: crypto.randomUUID(), workspace, title })
}

export async function rename(id: string, title: string) {
  await db.from(tasks).where({ id }).update({ title })
}

export async function setDone(id: string, done: boolean) {
  await db.from(tasks).where({ id }).update({ done })
}

export async function assign(id: string, assignee: string | null) {
  await db.from(tasks).where({ id }).update({ assignee })
}

export async function vote(id: string) {
  await db
    .from(tasks)
    .where({ id })
    .update({ votes: add(1) })
}

export async function remove(id: string) {
  await db.from(tasks).where({ id }).delete()
}
