// A sync definition's types are those of the package that is built
// (packages/definition). What is not built is declared here.

import type { Manifest } from '@mofu-sync/definition'

export type { ColumnDefinition, Definition, Manifest, Reference, TableDefinition } from '@mofu-sync/definition'

/** What is wrong with going from one manifest to the next, for a device still on the first. Empty where nothing is. */
export declare function breaks(from: Manifest, to: Manifest): string[]
