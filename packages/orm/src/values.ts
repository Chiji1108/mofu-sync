import type { Live } from '@mofu-sync/client'
import type { Snapshot } from './index.ts'

type Result<T> = IteratorResult<T, undefined>

export interface ValueIterator<T> extends AsyncIterableIterator<T, undefined> {
  [Symbol.asyncDispose](): Promise<void>
  return(): Promise<Result<T>>
  [Symbol.asyncIterator](): ValueIterator<T>
}

export interface SnapshotSource<T> extends Live<Snapshot<T>> {
  /** Called on store shutdown, including when the first read is still pending. */
  subscribe(changed: () => void, closed?: () => void): () => void
}

/** Live state for rendering, or just the ready values for a for-await loop. */
export interface Watch<T> extends SnapshotSource<T>, AsyncIterable<T> {
  values(options?: { signal?: AbortSignal }): ValueIterator<T>
  [Symbol.asyncIterator](): ValueIterator<T>
}

const done = Object.freeze({ done: true, value: undefined } as const)

/** One lazy reader per loop. A slow reader keeps only the latest snapshot.
 * A manual return() must detach even when an earlier next() is pending. */
function iterate<T>(source: SnapshotSource<T>, signal?: AbortSignal): ValueIterator<T> {
  const waiting: PromiseWithResolvers<Result<T>>[] = []
  let stop: (() => void) | undefined
  let latest: IteratorYieldResult<T> | undefined
  let failed: { error: unknown } | undefined
  let ended = false

  function finish(reason?: { error: unknown }) {
    if (ended) return
    ended = true
    latest = undefined
    stop?.()
    stop = undefined
    signal?.removeEventListener('abort', abort)
    if (!waiting.length) failed = reason
    for (const pending of waiting.splice(0)) {
      if (reason) pending.reject(reason.error)
      else pending.resolve(done)
    }
  }
  function abort() { finish({ error: signal!.reason }) }

  function changed() {
    const state = source.current
    if (ended || state.state === 'loading') return
    if (state.state === 'error') return finish(state)
    const pending = waiting.shift()
    const result = { done: false, value: state.value } as const
    if (pending) pending.resolve(result)
    else latest = result
  }

  return {
    [Symbol.asyncIterator]() { return this },
    async next() {
      if (!stop && !ended) {
        try {
          signal?.throwIfAborted()
          signal?.addEventListener('abort', abort, { once: true })
          stop = source.subscribe(changed, () => finish())
          if (ended) stop()
          else if (source.current.state !== 'loading') changed()
        } catch (error) {
          finish({ error })
        }
      }
      if (failed) {
        const { error } = failed
        failed = undefined
        throw error
      }
      if (ended) return done
      if (latest) {
        const result = latest
        latest = undefined
        return result
      }
      const pending = Promise.withResolvers<Result<T>>()
      waiting.push(pending)
      return pending.promise
    },
    async return() {
      finish()
      failed = undefined
      return done
    },
    async [Symbol.asyncDispose]() {
      await this.return()
    },
  }
}

export function iterable<T>(source: SnapshotSource<T>): Watch<T> {
  return Object.assign(source, {
    [Symbol.asyncIterator]: () => iterate(source),
    values: (options?: { signal?: AbortSignal }) => iterate(source, options?.signal),
  })
}
