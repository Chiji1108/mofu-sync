// The proposed API of the package for Yjs, as types: a column that holds
// a Yjs document's state, merged with Yjs.

import type { Merged } from './merge.ts'

/** The column holds a document's state as one update (`Y.encodeStateAsUpdate`). */
export declare function yjs(): Merged<Uint8Array>
