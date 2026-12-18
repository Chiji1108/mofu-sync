import { WorkerEntrypoint } from 'cloudflare:workers'
import type { Stream } from '@mofu-sync/durable-objects'

// The Worker on one's own machine: `worker.ts`, and something to take the place of the stream of K2, of which there is none
// there. It takes what the actors tell and keeps nothing, so the search across workspaces finds nothing on one's own machine.

export * from './worker.ts'
export { default } from './worker.ts'

export class LocalStream extends WorkerEntrypoint implements Stream {
  async send() {
    return { success: true as const }
  }
}
