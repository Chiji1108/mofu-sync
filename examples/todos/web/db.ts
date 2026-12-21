import { sqlocal } from '@mofu-sync/sqlocal'
import { SQLocal } from 'sqlocal'
import { open } from './sync.gen.ts'

// The original file. An independent browser tab can use ?file= to try
// adopting a second device's rows with the same legacy integer keys.
const databasePath = new URLSearchParams(location.search).get('file') ?? 'todos.sqlite3'
export const client = new SQLocal({ databasePath, reactive: true })
const database = sqlocal(client)
export let db: Awaited<ReturnType<typeof open>>

// Call this on a device that has never signed in. For an account-owned
// file, open it through startSync with the authenticated identity.
export async function migrate() {
  db = await open({ database })
}

export async function signIn(identity: string, server: string) {
  db?.close()
  db = await open({ database, server, identity, pollInterval: 1_000 })
  return db
}
