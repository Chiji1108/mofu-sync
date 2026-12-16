import { arrival } from '@mofu-sync/drizzle'
import { and, eq, gt, sql } from 'drizzle-orm'
import { useEffect, useMemo, useState } from 'react'
import { useReactiveQuery } from 'sqlocal/react'
import { client, db } from './db.ts'
import { messages } from './schema.ts'
import { idOf } from './workspace.ts'

/** A message that was found, and a little of it. `arrival` is null where it has not been sent yet. */
export type Hit = { id: string; channelId: string; author: string; excerpt: string; arrival: number | null }
const most = 20

// What this device has of the workspace, what is not sent yet included.
function onDevice(workspace: string, words: string) {
  const at = sql<number>`instr(lower(${messages.body}), lower(${words}))`
  const arrived = arrival(messages, messages.workspace)
  return db
    .select({
      id: messages.id,
      channelId: messages.channelId,
      author: messages.author,
      excerpt: sql<string>`substr(${messages.body}, max(1, ${at} - 30), 120)`.as('excerpt'),
      arrival: arrived.as('arrival'),
    })
    .from(messages)
    .where(and(eq(messages.workspace, workspace), words === '' ? sql`false` : gt(at, 0)))
    .orderBy(sql`${arrived} desc nulls first`)
    .limit(most + 1) // as the server does
}

/**
 * Messages with these words. Those on this device are there at once, and the server's once the person has stopped typing:
 * it has every message, and reads all of them. Its answer is shown and not kept. Nothing is asked while `composing`,
 * when the words are not yet what the person means.
 */
export function useSearch(workspace: string, words: string, composing: boolean) {
  const query = useMemo(() => onDevice(workspace, words), [workspace, words])
  const { data: here, setQuery } = useReactiveQuery(client, query)
  useEffect(() => setQuery(query), [setQuery, query])

  const [answer, setAnswer] = useState<{ words: string; hits: Hit[] | null }>()
  useEffect(() => {
    if (!words || composing) return
    const asking = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`https://workspace.example/workspaces/${idOf(workspace)}/search?q=${encodeURIComponent(words)}`, { signal: asking.signal })
        if (!response.ok) throw new Error(`the search was not answered: ${response.status}`)
        setAnswer({ words, hits: await response.json() })
      } catch {
        if (!asking.signal.aborted) setAnswer({ words, hits: null })
      }
    }, 300)
    return () => {
      clearTimeout(timer)
      asking.abort()
    }
  }, [workspace, words, composing])

  // What was answered to other words is not shown for these.
  const there = answer?.words === words ? answer.hits : undefined
  // Where both have a message, it is as this device has it: an edit may not have been sent.
  const hits = new Map([...(there ?? []), ...here].map((hit) => [hit.id, hit]))
  // They are counted together: a few of this device's own may be what makes them more than is shown.
  const more = hits.size > most
  return {
    hits: [...hits.values()].sort((a, b) => (b.arrival ?? Number.MAX_SAFE_INTEGER) - (a.arrival ?? Number.MAX_SAFE_INTEGER)).slice(0, most),
    /** What the server said: nothing yet, all there is, only the newest, or it could not be asked. */
    server: there === undefined ? ('asked' as const) : there === null ? ('away' as const) : more ? ('newest' as const) : ('all' as const),
  }
}
