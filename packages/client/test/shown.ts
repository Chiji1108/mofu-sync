// What a package for a UI framework is tried with, in a browser: an actor and a partition that are not the client's, a
// component of the framework's that shows them, and whether what is shown follows them and lets go of them.

import type { Connection, HeldRange, Live, Status } from '../src/types.ts'

type Kept<T> = Live<T> & { set(value: T): void; readonly heard: number; readonly everHeard: number }
export const live = <T>(value: T): Kept<T> => {
  const heard = new Set<() => void>()
  let ever = 0
  return {
    get current() { return value },
    get heard() { return heard.size },
    get everHeard() { return ever },
    subscribe(changed) {
      // Two of the same function are two that listen.
      const one = () => changed()
      heard.add(one)
      ever++
      return () => void heard.delete(one)
    },
    set(next) {
      value = next
      for (const changed of [...heard]) changed()
    },
  }
}
const held = () => {
  let n = 0
  let ever = 0
  return { hold: () => (n++, ever++, () => void n--), get held() { return n }, get everHeld() { return ever } }
}
export const world = () => {
  let loaded = 0
  const partition = Object.assign(held(), {
    status: live<Status>('loading'),
    ranges: live<HeldRange[]>([]),
    async loadNewest() { loaded++ },
    async loadOlder() {},
    async loadNewer() {},
    async loadAround() {},
  })
  const asked: unknown[][] = []
  const actor = Object.assign(held(), { status: live<Status>('loading'), connection: live<Connection>('connecting'), partition: (...of: unknown[]) => (asked.push(of), partition) })
  const count = live(0)
  /** How many holds and listeners there have been in all: none, of what was only rendered on a server. */
  const begun = () => [actor.everHeld, partition.everHeld, actor.connection.everHeard, actor.status.everHeard, partition.status.everHeard, partition.ranges.everHeard, count.everHeard]
  return { actor, partition, asked, count, begun, loads: () => loaded }
}
export type World = ReturnType<typeof world>

const settled = () => new Promise((done) => setTimeout(done, 50))
/**
 * `mount` shows, in `#shown`, the connection and status of the actor, the status of its partition `messages` of `general`,
 * how many ranges that has and whether there are older rows, and the count: each read through the package. It gives back
 * how to change its props in place and how to unmount it.
 */
export async function shows(mount: (target: HTMLElement, world: World) => { switchTo(next: World): void; unmount(): unknown }): Promise<void> {
  const out = document.querySelector('#out')!
  try {
    const w = world()
    const target = document.querySelector<HTMLElement>('#app')!
    const shown = () => target.querySelector('#shown')?.textContent?.replace(/\s+/g, ' ').trim()
    const is = (what: string, a: unknown, b: unknown) => {
      if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: ${JSON.stringify(a)}, and not ${JSON.stringify(b)}`)
    }
    const { switchTo, unmount } = mount(target, w)
    await settled()
    is('as it is first shown', shown(), 'connecting loading loading 0 false 0')
    is('what is held', [w.actor.held, w.partition.held, w.asked], [1, 1, [['messages', 'general']]])
    w.actor.connection.set('synced')
    w.actor.status.set('ready')
    w.partition.ranges.set([{ after: 0, through: null, hasOlder: true, hasNewer: false }])
    w.count.set(5)
    await settled()
    is('after each changed', shown(), 'synced ready loading 1 true 5')
    w.partition.status.set('ready')
    w.partition.ranges.set([{ after: 0, through: 4, hasOlder: true, hasNewer: false }, { after: 9, through: null, hasOlder: false, hasNewer: false }])
    await settled()
    is('after the partition changed', shown(), 'synced ready ready 2 false 5')
    const released = (value: World) => {
      const { actor, partition, count } = value
      is('released holds', [actor.held, partition.held], [0, 0])
      is('released listeners', [actor.status.heard, actor.connection.heard, partition.status.heard, partition.ranges.heard, count.heard], [0, 0, 0, 0, 0])
    }
    const next = world()
    next.count.set(8)
    switchTo(next)
    await settled()
    released(w)
    is('after switching owners', shown(), 'connecting loading loading 0 false 8')
    is('the new holds', [next.actor.held, next.partition.held], [1, 1])
    target.querySelector('button')!.click()
    is('load the new partition', [w.loads(), next.loads()], [0, 1])
    w.count.set(10)
    next.actor.connection.set('offline')
    next.count.set(9)
    await settled()
    is('only the new subscriptions remain', shown(), 'offline loading loading 0 false 9')
    await unmount()
    await settled()
    released(next)
    out.textContent = 'all passed'
  } catch (e) {
    out.textContent = `${e instanceof Error ? e.message : e}: failed`
  }
}
