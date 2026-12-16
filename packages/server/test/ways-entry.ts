// What `@mofu-sync/server` is where the actor is built to be compared (`packages/durable-objects/test/compare.ts`).
export * from '../src/index.ts'
import type { Options } from '../src/index.ts'
import { ways, type Way } from './ways.ts'

declare const WAY: Way
declare const KEEP: number
const Way = ways[WAY] as new (options: Options & { keep?: number }) => InstanceType<(typeof ways)['rows']>
class Compared extends Way {
  constructor(options: Options) {
    super({ ...options, keep: KEEP })
  }
}
export { Compared as Core }
