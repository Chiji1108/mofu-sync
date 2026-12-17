import type { Page } from '@mofu-sync/server'
import { Device, type Part, type Session } from '../src/device.ts'
/** A device with what is held of it beside it, for tests that are of the device alone. `want` holds, `unwant` lets go and drops at once. */
export class HoldingDevice extends Device {
  held = new Map<string, Part>()
  always: string[] = []
  want(p: Part) { this.held.set(JSON.stringify(p), p); return this.touch([p], 0) }
  unwant(p: Part) { this.held.delete(JSON.stringify(p)); return this.drop(p) }
  isHeld(p: Part) { return this.always.includes(p.table) || this.held.has(JSON.stringify(p)) }
  override asks(s: Session) { return super.asks(s, [...this.held.values(), ...this.always.map((table) => ({ actor: s.actor, table, partition: null }))]) }
  // The model passes over a page of what was let go of meanwhile. As a page of what is only kept it would do no harm.
  override async page(s: Session, page: Page) {
    const ask = s.asked.get(page.request)
    if (ask && !('keys' in ask) && !this.isHeld({ actor: s.actor, table: ask.table, partition: ask.partition as string })) return void s.asked.delete(page.request)
    return super.page(s, page)
  }
  async readOn(p: Part, places?: any[]) { if (this.isHeld(p)) await this.read(p, places ?? (await this.before(p)), 0) }
}
