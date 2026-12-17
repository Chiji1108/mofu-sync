// Search across every workspace a person is in. No sync actor can answer
// this: each holds one workspace. It is asked of the projection in D1,
// which the reader fills (reader.ts).

// What is found is a key, not a message: the projection runs behind, so
// someone just removed may still be a member in it. The device brings
// the message in from its workspace, which checks who asks as of now.
export type Found = { workspace: string; channelId: string; id: string }

// Of messages `m`, those this person (?1) may read: of a workspace they are a member of, and not for others only.
// The projection holds every row, and Mofu does not stand in front of it.
export const readable = `
  EXISTS (SELECT 1 FROM members who WHERE who.actor = m.actor AND who.userId = ?1)
  AND NOT EXISTS (SELECT 1 FROM json_each(m.hiddenFrom) WHERE value = ?1)
  AND (m.visibleTo IS NULL OR EXISTS (SELECT 1 FROM json_each(m.visibleTo) WHERE value = ?1))`

export async function search(database: D1Database, identity: string, words: string) {
  const { results } = await database
    .prepare(
      `SELECT m.actor AS workspace, m.channelId, m.id FROM messages m
       WHERE instr(lower(m.body), lower(?2)) > 0 AND ${readable}
       LIMIT 50`,
    )
    .bind(identity, words)
    .all<Found>()
  return results
}
