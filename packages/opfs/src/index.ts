// Where a browser keeps the bytes of attachments: its own file system (OPFS).

import type { Files } from '@mofu-sync/client'

/**
 * The bytes of attachments in the browser's own file system, in a directory of that name, and the most room they may take. Which
 * may leave to make room is the client's to say: one the server does not have yet, or that a write still to send references, is
 * never removed. A browser may clear all of it when room is short, unless it has promised to keep the site's storage
 * (`navigator.storage.persist()`).
 *
 * A file is there whole or not at all: it is written beside, and put in place as the writing ends. When one was last read is known
 * of this tab, for as long as it is open; of the others it is when they were written.
 */
export function opfs({ directory, maxBytes }: { directory: string; maxBytes?: number }): Files {
  let opened: Promise<FileSystemDirectoryHandle> | undefined
  const folder = () => (opened ??= navigator.storage.getDirectory().then((root) => root.getDirectoryHandle(directory, { create: true })))
  const read = new Map<string, Date>()
  /** Nothing where the file is not there. */
  const missing = (e: unknown) => ((e as { name?: string }).name === 'NotFoundError' ? null : Promise.reject(e))
  return {
    maxBytes,
    async write(id, file) {
      const to = await (await (await folder()).getFileHandle(id, { create: true })).createWritable()
      try {
        await to.write(file)
        await to.close()
      } catch (e) {
        await to.abort().catch(() => {})
        throw e
      }
      read.set(id, new Date())
    },
    async read(id) {
      const file = await (await folder()).getFileHandle(id).then((handle) => handle.getFile(), missing)
      // What `createWritable` made and never closed has no bytes: it is not there.
      if (!file || file.size === 0) return null
      read.set(id, new Date())
      return file
    },
    async remove(id) {
      read.delete(id)
      await (await folder()).removeEntry(id).catch(missing)
    },
    async list() {
      const kept: { id: string; size: number; read: Date }[] = []
      for await (const handle of (await folder()).values()) {
        if (handle.kind !== 'file') continue
        const file = await (handle as FileSystemFileHandle).getFile().catch(missing)
        if (file && file.size > 0) kept.push({ id: handle.name, size: file.size, read: read.get(handle.name) ?? new Date(file.lastModified) })
      }
      return kept
    },
  }
}
