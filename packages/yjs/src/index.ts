// The package for Yjs: a column that holds a Yjs document's state, merged
// with Yjs.

import { diffUpdate, encodeStateVectorFromUpdate, mergeUpdates } from 'yjs'
import type { Payload } from '@mofu-sync/definition/merge'

const format: Payload = {
  representation: 'payload',
  format: 'yjs',
  merge: (held, arriving) => mergeUpdates([held, arriving]),
  diff: (current, confirmed) => diffUpdate(current, encodeStateVectorFromUpdate(confirmed)),
}

/** The column holds a document's state as one update (`Y.encodeStateAsUpdate`). */
export function yjs(): Payload {
  return format
}
