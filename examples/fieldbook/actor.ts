import { actor, SyncActor } from '@mofu-sync/durable-objects/orm'
import { Escrow } from '@mofu-sync/escrow'
import { space, stock } from './generated/server.ts'

export class Space extends SyncActor {
  protected mofu = actor(this.ctx, space, {
    connect: (account) => (account === 'demo' ? 'write' : null),
    writes: {
      pages: 'anyone',
      // The generated validator still requires a verified installation.
      stock: 'anyone',
    },
  })

  // A trusted Worker calls these methods. They are not public HTTP routes.
  provision(sku: string, count: number) {
    this.mofu.transaction(() => {
      if (this.read(sku)) return
      this.mofu.insert(stock, { id: sku, quantity: Escrow.create(count) })
    })
  }

  allocate(sku: string, installation: string, units: number, requestId: string) {
    this.mofu.transaction(() => {
      const held = this.read(sku)
      if (!held) throw new Error('Unknown item')
      const next = held.grant(installation, units, requestId)
      if (next !== held) this.mofu.update(stock, { id: sku }, { quantity: next })
    })
  }

  private read(sku: string) {
    return this.mofu.db.from(stock).where({ id: sku }).first()?.quantity
  }
}
