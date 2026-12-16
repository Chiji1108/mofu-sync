// Search across every workspace a person is in. No sync actor can answer
// this: each holds one workspace. It is asked of the projection in D1,
// which the reader fills (reader.ts).

// What is found is a key, not a message: the projection runs behind, so
// someone just removed may still be a member in it. The device brings
// the message in from its workspace, which checks who asks as of now.
export type Found = { workspace: string; channelId: string; id: string }

export async function search(database: D1Database, identity: string, words: string) {
  const { results } = await database
    .prepare(
      `SELECT m.actor AS workspace, m.channelId, m.id
       FROM messages m
       -- Only workspaces this person is a member of.
       JOIN members who ON who.actor = m.actor AND who.userId = ?1
       WHERE instr(lower(m.body), lower(?2)) > 0
       -- The projection holds every row, those not for this person too.
       AND NOT EXISTS (SELECT 1 FROM json_each(m.excluded) WHERE value = ?1)
       AND (m.included IS NULL OR EXISTS (SELECT 1 FROM json_each(m.included) WHERE value = ?1))
       LIMIT 50`,
    )
    .bind(identity, words)
    .all<Found>()
  return results
}
