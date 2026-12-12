// The proposed shape of `@mofu-sync/cli`'s configuration, as types.
//
//   mofu generate          write the manifests and each platform's file
//   mofu generate --check  fail if what is committed is not what would be written
//   mofu check             each platform's tables, as SQLite reports them, against the manifests
//   mofu breaking          the manifests against those of another commit
//
// What is generated is the sync definition and nothing else: no tables,
// no migrations, none of the app's types. The same definitions give the
// same files, byte for byte, with no network; the files are committed, so
// that an iPhone or Android build needs neither Node nor this command.

import type { Definition } from './definition.ts'

export type Config = {
  /** The definitions, as `define` gives them. */
  definitions: Definition[]
  /** The directory the manifests are written to, one `<actor>.json` each. */
  manifests: string
  /** The file written for each platform that has one. */
  generate: {
    typescript?: string
    swift?: string
    kotlin?: string
    rust?: string
  }
}

export declare function config(config: Config): Config
