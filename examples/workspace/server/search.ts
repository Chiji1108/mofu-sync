// Search across every workspace a person is in. No sync actor can answer
// this: each holds one workspace. It is asked of the projection in D1,
// which the reader fills (reader.ts).

export type Found = { workspace: string; channelId: string; id: string; body: string }

export async function search(database: D1Database, identity: string, words: string) {
  const { results } = await database
    .prepare(
      `SELECT m.actor AS workspace, m.channelId, m.id, m.body
       FROM messages m
       -- Only workspaces this person is a member of.
       JOIN members who ON who.actor = m.actor AND who.userId = ?1
       WHERE m.body LIKE ?2
       -- The projection holds every row, those kept from someone too.
       AND NOT EXISTS (SELECT 1 FROM json_each(m.kept_from) WHERE value = ?1)
       LIMIT 50`,
    )
    .bind(identity, `%${words}%`)
    .all<Found>()
  return results
}
