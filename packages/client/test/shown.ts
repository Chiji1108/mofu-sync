// What a package for a UI framework is tried with, in a browser: an actor and a partition that are not the client's, a
// component of the framework's that shows them, and whether what is shown follows them and lets go of them.

import type { Live } from '../src/types.ts'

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
  const partition = Object.assign(held(), { status: live('loading'), ranges: live<{ after: number; through: number | null; hasOlder: boolean }[]>([]), loadNewest() {}, loadOlder() {}, loadNewer() {}, loadAround() {} })
  const asked: unknown[][] = []
  const actor = Object.assign(held(), { status: live('loading'), connection: live('connecting'), partition: (...of: unknown[]) => (asked.push(of), partition) })
  const count = live(0)
  /** How many holds and listeners there have been in all: none, of what was only rendered on a server. */
  const begun = () => [actor.everHeld, partition.everHeld, actor.connection.everHeard, actor.status.everHeard, partition.status.everHeard, partition.ranges.everHeard, count.everHeard]
  return { actor, partition, asked, count, begun }
}
export type World = ReturnType<typeof world>

const settled = () => new Promise((done) => setTimeout(done, 50))
/**
 * `mount` shows, in `#shown`, the connection and status of the actor, the status of its partition `messages` of `general`,
 * how many ranges that has and whether there are older rows, and the count: each read through the package. It gives back
 * what takes the component away.
 */
export async function shows(mount: (target: HTMLElement, world: World) => () => unknown): Promise<void> {
  const out = document.querySelector('#out')!
  try {
    const w = world()
    const target = document.querySelector<HTMLElement>('#app')!
    const shown = () => target.querySelector('#shown')?.textContent?.replace(/\s+/g, ' ').trim()
    const is = (what: string, a: unknown, b: unknown) => {
      if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: ${JSON.stringify(a)}, and not ${JSON.stringify(b)}`)
    }
    const unmount = mount(target, w)
    await settled()
    is('as it is first shown', shown(), 'connecting loading loading 0 false 0')
    is('what is held', [w.actor.held, w.partition.held, w.asked], [1, 1, [['messages', 'general']]])
    w.actor.connection.set('synced')
    w.actor.status.set('ready')
    w.partition.ranges.set([{ after: 0, through: null, hasOlder: true }])
    w.count.set(5)
    await settled()
    is('after each changed', shown(), 'synced ready loading 1 true 5')
    w.partition.status.set('ready')
    w.partition.ranges.set([{ after: 0, through: 4, hasOlder: true }, { after: 9, through: null, hasOlder: false }])
    await settled()
    is('after the partition changed', shown(), 'synced ready ready 2 false 5')
    await unmount()
    await settled()
    is('held once it is gone', [w.actor.held, w.partition.held], [0, 0])
    is('listened to once it is gone', [w.actor.status.heard, w.actor.connection.heard, w.partition.status.heard, w.partition.ranges.heard, w.count.heard], [0, 0, 0, 0, 0])
    out.textContent = 'all passed'
  } catch (e) {
    out.textContent = `${e instanceof Error ? e.message : e}: failed`
  }
}
