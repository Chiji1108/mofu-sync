import { arrival, sql } from '@mofu-sync/orm'
import { useEffect, useState } from 'react'
import { useQuery } from '@mofu-sync/react'
import { db } from './db.ts'
import { messages } from './schema.ts'

/** A message that was found, and a little of it. `arrival` is null where it has not been sent yet. */
export type Hit = { id: string; channelId: string; author: string; excerpt: string; arrival: number | null }
type Answer = { workspace: string; words: string; hits: (Hit & { channelName: string | null })[] | null }
const most = 20

// What this device has of the workspace, what is not sent yet included.
function onDevice(workspace: string, words: string) {
  const at = sql<number>`instr(lower(${messages.c.body}), lower(${words}))`
  return db
    .from(messages)
    .where({ workspace })
    .where(sql<boolean>`${words} <> '' AND ${at} > 0`)
    .orderBy(arrival(messages).desc().nullsFirst())
    .limit(most + 1)
    .select({
      id: messages.c.id,
      channelId: messages.c.channelId,
      author: messages.c.author,
      excerpt: sql<string>`substr(${messages.c.body}, max(1, ${at} - 30), 120)`,
      arrival: arrival(messages),
    })
}

/**
 * Messages with these words. Those on this device are there at once, and the server's once the person has stopped typing:
 * it has every message, and reads all of them. Its answer is shown and not kept. Nothing is asked while `composing`,
 * when the words are not yet what the person means.
 */
export function useSearch(workspace: string, words: string, composing: boolean) {
  const { data: here } = useQuery(() => onDevice(workspace, words), [workspace, words])

  const [answer, setAnswer] = useState<Answer>()
  useEffect(() => {
    if (!words || composing) return
    const asking = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`/workspaces/${workspace}/search?q=${encodeURIComponent(words)}`, { signal: asking.signal })
        if (!response.ok) throw new Error(`the search was not answered: ${response.status}`)
        const hits = await response.json()
        if (!asking.signal.aborted) setAnswer({ workspace, words, hits })
      } catch {
        if (!asking.signal.aborted) setAnswer({ workspace, words, hits: null })
      }
    }, 300)
    return () => {
      clearTimeout(timer)
      asking.abort()
    }
  }, [workspace, words, composing])

  const there = answer?.workspace === workspace && answer.words === words ? answer.hits : undefined
  const channelNames = new Map(there?.map((hit) => [hit.channelId, hit.channelName]))
  // Where both have a message, it is as this device has it: an edit may not have been sent.
  const hits = new Map([...(there ?? []), ...here].map((hit) => [hit.id, hit]))
  // They are counted together: a few of this device's own may be what makes them more than is shown.
  const more = hits.size > most
  return {
    channelNames,
    hits: [...hits.values()]
      .sort((a, b) => (b.arrival ?? Number.MAX_SAFE_INTEGER) - (a.arrival ?? Number.MAX_SAFE_INTEGER))
      .slice(0, most),
    /** What the server said: nothing yet, all there is, only the newest, or it could not be asked. */
    server:
      there === undefined ? ('asked' as const) : there === null ? ('away' as const) : more ? ('newest' as const) : ('all' as const),
  }
}
