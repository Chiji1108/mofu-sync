import type { Tabs } from '@mofu-sync/client'

/** Holds survive until released or the owning tab dies. Broadcasts sent
 * after a hold wait for it to be visible to the elected sync client. */
export function tabs(prefix: string): Tabs {
  const listeners = new Set<(message: object) => void>()
  let channel: BroadcastChannel | undefined
  let queue = Promise.resolve()
  const mine = new Set<() => void>()
  const holds = prefix + 'hold:'
  return {
    hold(name) {
      const release = Promise.withResolvers<void>()
      mine.add(release.resolve)
      queue = queue.then(() => {
        if (!mine.has(release.resolve)) return
        const granted = Promise.withResolvers<void>()
        void navigator.locks.request(holds + name, { mode: 'shared' }, () => {
          granted.resolve()
          return release.promise
        }).catch(granted.reject)
        return granted.promise
      })
      return () => {
        queue = queue.then(() => {
          mine.delete(release.resolve)
          release.resolve()
        })
      }
    },
    async held() {
      await queue
      const { held = [] } = await navigator.locks.query()
      return new Set(held.flatMap(({ name }) => name?.startsWith(holds) ? [name.slice(holds.length)] : []))
    },
    say(message) {
      const target = channel
      if (!target) return
      void queue.then(() => {
        if (target !== channel) return
        target.postMessage(message)
        for (const listener of [...listeners]) listener(message)
      })
    },
    listen(listener) {
      const target = channel ??= new BroadcastChannel(prefix + 'sync')
      target.onmessage = event => {
        if (channel === target) for (const one of [...listeners]) one(event.data)
      }
      listeners.add(listener)
      return () => {
        if (channel !== target || !listeners.delete(listener) || listeners.size) return
        for (const release of mine) release()
        mine.clear()
        channel.close()
        channel = undefined
      }
    },
  }
}
