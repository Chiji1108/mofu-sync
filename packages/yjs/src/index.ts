// The package for Yjs: a column that holds a Yjs document's state, merged
// with Yjs.

import { diffUpdate, encodeStateVectorFromUpdate, mergeUpdates } from 'yjs'
import type { Merged } from '../../api/src/merge.ts'

const format: Merged<Uint8Array> = {
  format: 'yjs',
  merge: (held, arriving) => mergeUpdates([held, arriving]),
  diff: (current, confirmed) => diffUpdate(current, encodeStateVectorFromUpdate(confirmed)),
}

/** The column holds a document's state as one update (`Y.encodeStateAsUpdate`). */
export function yjs(): Merged<Uint8Array> {
  return format
}
