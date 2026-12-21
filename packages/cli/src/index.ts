import type { SchemaIR } from '@mofu-sync/definition/schema'

/** Every path is relative to mofu.config.ts. Specify just the targets the
 * application uses. The server gets separate types without local columns. */
export type Project = {
  schema: SchemaIR
  manifests?: string
  migrations?: string
  /** Folder of named, checked .sql statements, one per file. */
  queries?: string
  generate: {
    server?: string
    typescript?: string
    swift?: string
    kotlin?: { file: string; package: string }
    rust?: string
  }
}

export const project = (options: Project): Project => options
