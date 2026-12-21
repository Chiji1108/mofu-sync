import { signIn } from './db.ts'
import { person } from './sync.gen.ts'

let signedIn: string | null = null
export const me = () => signedIn

/** The authenticated server maps each account to its own PersonActor.
 * Select the same account's file on subsequent launches. */
export async function startSync(identity: string, server = location.origin + '/sync') {
  const db = await signIn(identity, server)
  // Explicitly claim the local rows. The generated triggers capture the
  // SQL changes atomically. A retry finds no unclaimed rows.
  await db.transaction(async (tx) => {
    await tx.sql('UPDATE lists SET person = ? WHERE person IS NULL', [identity])
    await tx.sql('UPDATE todos SET person = ? WHERE person IS NULL', [identity])
  })
  signedIn = identity
  const actor = db.actor(person, identity)
  actor.hold()
  return actor
}
