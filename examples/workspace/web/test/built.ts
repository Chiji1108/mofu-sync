import { digest, type Definition, type Manifest } from '@mofu-sync/definition'

/** A definition without what is not built: files, and columns of a document. */
export function built({ manifest }: Definition): Definition {
  const of: Manifest = {
    ...manifest,
    tables: manifest.tables.filter((t) => !t.columns.some((c) => c.attachment)).map((t) => ({ ...t, columns: t.columns.filter((c) => c.representation !== 'payload') })),
  }
  return { format: 1, digest: digest(of), manifest: of }
}
