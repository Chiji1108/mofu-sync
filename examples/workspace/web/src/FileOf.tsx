import { useLive } from '@mofu-sync/react'
import type { Reference } from '@mofu-sync/client'
import type { Media } from './media.ts'
import { useEffect, useMemo, useState } from 'react'
import type { files } from './schema.ts'
import { useWorkspace } from './workspace.ts'

// Where to show a reference from: a file in this browser's store, or its
// URL on the server. Null while that is not known, or where there is
// nothing to show.
function useSource(reference: Reference<unknown> | null) {
  const workspace = useWorkspace()
  // An attachment never changes: its id says all of it.
  const location = useLive(
    useMemo(() => (reference ? workspace.attachments.location(reference) : nowhere), [workspace, reference?.id]),
  )
  const file = location?.at === 'device' ? location.file : null
  const [made, setMade] = useState<string | null>(null)
  useEffect(() => {
    if (!file) return
    const url = URL.createObjectURL(file)
    setMade(url)
    return () => (setMade(null), URL.revokeObjectURL(url))
  }, [file])
  return location?.at === 'server' ? location.url : made
}
const nowhere = { current: undefined, subscribe: () => () => {} }

// How far a file has got, on the device that sends it. Nothing on any other.
function Sending({ id }: { id: string }) {
  const upload = useLive(useWorkspace().attachments.uploads).find((one) => one.id === id)
  return upload && <progress value={upload.sent} max={upload.size} aria-label="Sending" className="block w-40" />
}

export function FileOf({ row }: { row: typeof files.$inferSelect }) {
  return (
    <>
      <Shown row={row} />
      <Sending id={row.file.id} />
    </>
  )
}

function Shown({ row }: { row: typeof files.$inferSelect }) {
  const source = useSource(row.file)
  const poster = useSource(row.poster)
  const { width, height } = (row.file.meta as Media | undefined) ?? {}

  // The row is here before its bytes may be: on the device that sent it
  // they are in its store; another waits for them to reach the server.
  if (!source) {
    return poster ? (
      <img src={poster} alt="" className="max-w-xs rounded opacity-60" />
    ) : (
      <p className="text-muted-foreground">A file on its way…</p>
    )
  }
  if (row.kind === 'image')
    return <img src={source} alt={row.file.name ?? ''} width={width} height={height} className="max-w-xs rounded" />
  // The browser plays from the URL as it reads it, a range at a time.
  if (row.kind === 'video') return <video src={source} poster={poster ?? undefined} controls className="max-w-xs rounded" />
  if (row.kind === 'audio') return <audio src={source} controls />
  return (
    <a href={source} download={row.file.name} className="underline">
      {row.file.name ?? 'A file'}
    </a>
  )
}
