import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { Input } from '@/components/ui/input'
import { useSearch } from './search.ts'
import { useWorkspace } from './workspace.ts'

const said = {
  asked: 'Searching the workspace…',
  away: 'Only what is on this device was searched: the workspace could not be asked.',
  all: 'That is all there is.',
  newest: 'Only the newest are shown. More words find fewer.',
}

export function Search({ channels }: { channels: { id: string; name: string }[] }) {
  const { id } = useWorkspace()
  const [typed, setTyped] = useState('')
  const [composing, setComposing] = useState(false)
  const words = typed.trim()
  const { hits, server, channelNames } = useSearch(id, words, composing)
  const channelName = (id: string) => channels.find((c) => c.id === id)?.name ?? channelNames.get(id) ?? 'Unknown channel'

  return (
    <search className="flex flex-col gap-2 text-sm">
      <Input
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={() => setComposing(false)}
        placeholder="Search messages"
      />
      {words && (
        <>
          <ul className="flex flex-col gap-1">
            {hits.map((hit) => (
              <li key={hit.id}>
                <Link
                  to="/workspaces/$id/channels/$channelId"
                  params={{ id, channelId: hit.channelId }}
                  search={{ at: hit.arrival ?? undefined }}
                  // Opened at it already, the address does not change, and it may have been scrolled away from.
                  onClick={() => document.getElementById(hit.id)?.scrollIntoView({ block: 'center' })}
                >
                  # {channelName(hit.channelId)} <b>{hit.author}</b> {hit.excerpt}
                </Link>
              </li>
            ))}
          </ul>
          <p role="status" className="text-muted-foreground">
            {server === 'all' && hits.length === 0 ? 'Nothing was found.' : said[server]}
          </p>
        </>
      )}
    </search>
  )
}
