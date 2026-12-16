import { DurableObject } from 'cloudflare:workers'
import { readable, type Found } from './search.ts'

// Search by what is meant, and not by the words. A model makes a vector of each message (Workers AI), and an index
// finds the nearest (Vectorize). Both follow the projection in D1 and know nothing of actors or streams.

type Env = { SEARCH: D1Database; AI: Ai; MEANING: Vectorize }
type Due = { n: number; actor: string; id: string; body: string | null }

// The types of Workers AI do not have this model yet.
async function embed(ai: Ai, input: string[]) {
  const run = ai.run as unknown as (model: string, of: { input: string[] }) => Promise<{ data: { embedding: number[] }[] }>
  const { data } = await run.call(ai, '@cf/google/embeddinggemma-2', { input })
  return data.map((d) => d.embedding)
}

// A vector's name has 64 bytes at most, and a workspace's name and a message's id together have more.
async function vectorOf({ actor, id }: { actor: string; id: string }) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${actor}/${id}`))
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// The next messages that changed, as they are now. False when none is left.
export async function embedSome(env: Env) {
  const { results } = await env.SEARCH
    .prepare('SELECT t.n, t.actor, t.id, m.body FROM to_embed t LEFT JOIN messages m ON m.actor = t.actor AND m.id = t.id ORDER BY t.n LIMIT 50')
    .all<Due>()
  if (results.length === 0) return false
  const due = new Map(await Promise.all(results.map(async (d) => [await vectorOf(d), d] as const)))
  const there = [...due].filter(([, d]) => d.body)
  const gone = [...due].filter(([, d]) => !d.body)
  if (there.length) {
    // The model reads 8,192 tokens at most. What comes after in a longer message is not found by its meaning.
    const vectors = await embed(env.AI, there.map(([, d]) => `title: none | text: ${d.body!.slice(0, 4000)}`))
    await env.MEANING.upsert(there.map(([vector, { actor, id }], i) => ({ id: vector, values: vectors[i]!, metadata: { actor, id } })))
  }
  if (gone.length) await env.MEANING.deleteByIds(gone.map(([vector]) => vector))
  // Only now. Stopped before, the same are done again and come to the same.
  await env.SEARCH.prepare('DELETE FROM to_embed WHERE n <= ?1').bind(results.at(-1)!.n).run()
  return true
}

// There is one of these, and its alarms never overlap: two at once could leave an older text's vector after a newer one's.
export class MeaningIndex extends DurableObject<Env> {
  async start() {
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now())
  }
  async alarm() {
    if (await embedSome(this.env)) await this.ctx.storage.setAlarm(Date.now())
  }
  // Every message once more: for a new index, or another model. No workspace is asked for anything.
  async again() {
    await this.env.SEARCH.prepare('INSERT INTO to_embed (actor, id) SELECT actor, id FROM messages').run()
    await this.start()
  }
}

export async function searchByMeaning(env: Env, identity: string, words: string) {
  const { results } = await env.SEARCH.prepare('SELECT actor FROM members WHERE userId = ?1').bind(identity).all<{ actor: string }>()
  const [asked] = await embed(env.AI, [`task: search result | query: ${words}`])
  // A filter has 2 KB at most: this many workspaces' names.
  const some = Array.from({ length: Math.ceil(results.length / 30) }, (_, i) => results.slice(i * 30, (i + 1) * 30).map((r) => r.actor))
  const answers = await Promise.all(
    some.map(($in) => env.MEANING.query(asked!, { topK: 50, returnMetadata: 'all', filter: { actor: { $in } } })),
  )
  const near = answers.flatMap((a) => a.matches).sort((x, y) => y.score - x.score).slice(0, 50).map((m) => m.metadata)
  // The index gives candidates and no more. What this person may read is asked of the rows.
  const { results: found } = await env.SEARCH
    .prepare(
      `SELECT m.actor AS workspace, m.channelId, m.id
       FROM json_each(?2) near JOIN messages m ON m.actor = near.value ->> 'actor' AND m.id = near.value ->> 'id'
       WHERE ${readable} ORDER BY near.key`,
    )
    .bind(identity, JSON.stringify(near))
    .all<Found>()
  return found
}
