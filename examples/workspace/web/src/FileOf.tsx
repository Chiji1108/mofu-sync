import type { Reference } from '@mofu-sync/drizzle'
import { useEffect, useState } from 'react'
import type { files } from './schema.ts'
import { useWorkspace, type Workspace } from './workspace.ts'

// Where to show a reference from: a file in this browser's store, or a URL
// the server gives for a few minutes. Null while that is not known, or
// where there is nothing to show.
function useSource(actor: Workspace, reference: Reference<unknown> | null) {
  const [source, setSource] = useState<string | null>(null)
  useEffect(() => {
    if (!reference) return setSource(null)
    let made: string | undefined
    let again: ReturnType<typeof setTimeout> | undefined
    let left = false
    const look = () =>
      void actor.attachments.locate(reference).then((located) => {
        if (left) return
        if (located.at === 'device') return setSource((made = URL.createObjectURL(located.file)))
        setSource(located.at === 'server' ? located.url : null)
        // The server's URL lasts a few minutes: ask for another as it ends.
        if (located.at === 'server') again = setTimeout(look, located.until.getTime() - Date.now())
        // The bytes are still with the device that made them: look again in a while.
        if (located.at === 'pending') again = setTimeout(look, 5_000)
      })
    look()
    return () => {
      left = true
      clearTimeout(again)
      if (made) URL.revokeObjectURL(made)
    }
    // An attachment never changes: its id says all of it.
  }, [actor, reference?.id])
  return source
}

export function FileOf({ row }: { row: typeof files.$inferSelect }) {
  const { actor } = useWorkspace()
  const source = useSource(actor, row.file)
  const poster = useSource(actor, row.poster)
  const { width, height } = row.file.app ?? {}

  // The row is here before its bytes may be: on the device that sent it
  // they are in its store; another waits for them to reach the server.
  if (!source) {
    return poster ? <img src={poster} alt="" className="max-w-xs rounded opacity-60" /> : <p className="text-muted-foreground">A file on its way…</p>
  }
  if (row.kind === 'image') return <img src={source} alt={row.file.name ?? ''} width={width} height={height} className="max-w-xs rounded" />
  // The browser plays from the URL as it reads it, a range at a time.
  if (row.kind === 'video') return <video src={source} poster={poster ?? undefined} controls className="max-w-xs rounded" />
  if (row.kind === 'audio') return <audio src={source} controls />
  return (
    <a href={source} download={row.file.name} className="underline">
      {row.file.name ?? 'A file'}
    </a>
  )
}
