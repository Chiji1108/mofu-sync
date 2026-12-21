import { open } from './sync.gen.ts'

// Keep each device's original SQLite data, including its integer keys.
const file = new URLSearchParams(location.search).get('file') ?? 'todos.sqlite3'
export let db: Awaited<ReturnType<typeof open>>

export async function migrate() {
  db = await open(file)
}

export async function signIn(identity: string, server: string) {
  await db?.close()
  db = await open({ file, server, identity, pollInterval: 1_000 })
  return db
}
