import type { Upload } from '@mofu-sync/client'
import type { Reference } from '@mofu-sync/drizzle'
import { useEffect, useState } from 'react'
import type { files } from './schema.ts'
import { useWorkspace, type Workspace } from './workspace.ts'

// Where to show a reference from: a file in this browser's store, or its
// URL on the server. Null while that is not known, or where there is
// nothing to show.
function useSource(actor: Workspace, reference: Reference<unknown> | null) {
  const [source, setSource] = useState<string | null>(null)
  useEffect(() => {
    if (!reference) return setSource(null)
    let made: string | undefined
    // Called again when the bytes reach the server: nothing here asks twice.
    const stop = actor.attachments.location(reference, (location) => {
      if (location.at === 'device') return setSource((made ??= URL.createObjectURL(location.file)))
      setSource(location.at === 'server' ? location.url : null)
    })
    return () => {
      stop()
      if (made) URL.revokeObjectURL(made)
    }
    // An attachment never changes: its id says all of it.
  }, [actor, reference?.id])
  return source
}

// How far a file has got, on the device that sends it. Nothing on any other.
function Sending({ id }: { id: string }) {
  const { actor } = useWorkspace()
  const [upload, setUpload] = useState<Upload>()
  useEffect(() => actor.attachments.uploads((all) => setUpload(all.find((one) => one.id === id))), [actor, id])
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
