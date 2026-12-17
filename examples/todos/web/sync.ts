import { mofu } from '@mofu-sync/client'
import { sqlocal } from '@mofu-sync/sqlocal'
import { client } from './db.ts'
import * as schema from './schema.ts'
import { person } from './sync.gen.ts'

let signedIn: string | null = null
export const me = () => signedIn

/** Called once the app has migrated, when somebody signs in, and at each start while they are. */
export async function startSync(identity: string) {
  const sync = await mofu({
    database: sqlocal(client),
    identity,
    schema,
    definitions: [person],
    server: 'https://todos.example/sync',
  })
  signedIn = identity
  // What was on this device alone is now the person's, and so is sent. At the next start there is nothing left to give.
  await client.batch((sql) => [
    sql`UPDATE lists SET person = ${identity} WHERE person IS NULL`,
    sql`UPDATE todos SET person = ${identity} WHERE person IS NULL`,
  ])
  const actor = sync.actor(person, identity)
  actor.hold()
  return actor
}
