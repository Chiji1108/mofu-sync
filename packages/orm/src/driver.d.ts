import type { Database } from '@mofu-sync/client'

// Consumers of the generated model need neither DOM nor Node driver types.
export function sqlite(file: string): Database & { close(options?: { force?: boolean }): Promise<void> }
export function snapshot(backup: Uint8Array | Blob): Promise<ReturnType<typeof sqlite>>
