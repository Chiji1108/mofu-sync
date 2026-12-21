import type { Files } from '@mofu-sync/client'

/** A device's files, in memory. */
export class Store implements Files {
  kept = new Map<string, Blob>()
  async write(id: string, file: Blob) {
    this.kept.set(id, file)
  }
  async read(id: string) {
    return this.kept.get(id) ?? null
  }
  async remove(id: string) {
    this.kept.delete(id)
  }
  async list() {
    return [...this.kept].map(([id, file]) => ({ id, size: file.size, read: new Date(0) }))
  }
}
