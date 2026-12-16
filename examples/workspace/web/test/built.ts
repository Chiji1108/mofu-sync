import { digest, type Definition, type Manifest } from '@mofu-sync/definition'

/** A definition without what is not built: rows that follow others, and columns of a document or a file. */
export function built({ manifest }: Definition): Definition {
  const of: Manifest = {
    ...manifest,
    tables: manifest.tables.filter((t) => !t.follows).map((t) => ({ ...t, columns: t.columns.filter((c) => c.representation !== 'payload') })),
  }
  return { format: 1, digest: digest(of), manifest: of }
}
