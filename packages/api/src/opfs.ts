// The proposed API of the package for a browser's own file system (OPFS),
// as types: where a browser keeps the bytes of attachments.

import type { Files } from './client.ts'

/**
 * The bytes of attachments in the browser's own file system (OPFS), in a
 * directory of that name. A browser may clear it when room is short,
 * unless it has promised to keep the site's storage.
 */
export declare function opfs(options?: { directory?: string }): Files
